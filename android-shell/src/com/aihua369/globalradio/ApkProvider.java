package com.aihua369.globalradio;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.database.MatrixCursor;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.provider.OpenableColumns;

import java.io.File;
import java.io.FileNotFoundException;

/**
 * Minimal stand-in for androidx FileProvider.
 *
 * API 24+ forbids exposing a file:// Uri to another app (FileUriExposedException),
 * so the downloaded update APK has to be handed to the system package installer
 * as content:// with a one-shot read grant. Pulling in androidx just for
 * FileProvider would drag a whole support library into a hand-built APK, so this
 * tiny provider serves the single file whose name is in the last path segment of
 * the Uri, and only from the app's own private "apk" directory.
 */
public class ApkProvider extends ContentProvider {

    public static final String AUTHORITY = "com.aihua369.globalradio.apk";
    private static final String DIR = "apk";

    /** Directory that holds downloaded update packages. */
    public static File apkDir(Context c) {
        File dir = c.getExternalFilesDir(DIR);
        if (dir == null) dir = new File(c.getFilesDir(), DIR);
        if (!dir.exists()) dir.mkdirs();
        return dir;
    }

    public static Uri uriFor(Context c, File file) {
        return new Uri.Builder()
                .scheme("content")
                .authority(AUTHORITY)
                .appendPath(file.getName())
                .build();
    }

    @Override
    public boolean onCreate() {
        return true;
    }

    private File resolve(Uri uri) throws FileNotFoundException {
        String name = uri == null ? null : uri.getLastPathSegment();
        if (name == null || name.isEmpty() || name.contains("/") || name.contains("..")) {
            throw new FileNotFoundException("bad name");
        }
        File f = new File(apkDir(getContext()), name);
        if (!f.isFile()) throw new FileNotFoundException(name);
        return f;
    }

    @Override
    public ParcelFileDescriptor openFile(Uri uri, String mode) throws FileNotFoundException {
        return ParcelFileDescriptor.open(resolve(uri), ParcelFileDescriptor.MODE_READ_ONLY);
    }

    @Override
    public Cursor query(Uri uri, String[] projection, String selection,
                        String[] selectionArgs, String sortOrder) {
        try {
            File f = resolve(uri);
            if (projection == null) {
                projection = new String[]{OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE};
            }
            MatrixCursor cur = new MatrixCursor(projection, 1);
            Object[] row = new Object[projection.length];
            for (int i = 0; i < projection.length; i++) {
                String col = projection[i];
                if (OpenableColumns.DISPLAY_NAME.equals(col)) row[i] = f.getName();
                else if (OpenableColumns.SIZE.equals(col)) row[i] = f.length();
            }
            cur.addRow(row);
            return cur;
        } catch (FileNotFoundException e) {
            return null;
        }
    }

    @Override
    public String getType(Uri uri) {
        return "application/vnd.android.package-archive";
    }

    @Override
    public Uri insert(Uri uri, ContentValues values) {
        return null;
    }

    @Override
    public int delete(Uri uri, String selection, String[] selectionArgs) {
        return 0;
    }

    @Override
    public int update(Uri uri, ContentValues values, String selection, String[] selectionArgs) {
        return 0;
    }
}
