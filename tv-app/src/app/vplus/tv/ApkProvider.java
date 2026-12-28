package app.vplus.tv;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.database.Cursor;
import android.net.Uri;
import android.os.ParcelFileDescriptor;

import java.io.File;
import java.io.FileNotFoundException;

/**
 * Entrega ao instalador do Android o APK novo que o app baixou (Updater).
 * Só existe um arquivo servido: cache/update/VPlusTV.apk. Sem AndroidX (não há FileProvider).
 */
public class ApkProvider extends ContentProvider {
    static final String AUTHORITY = "app.vplus.tv.apk";
    static final String NAME = "VPlusTV.apk";

    static File file(android.content.Context ctx) {
        return new File(dir(ctx), NAME);
    }

    /** Onde o download é gravado; só vira file() depois de conferido (MainActivity.isOurUpdate). */
    static File download(android.content.Context ctx) {
        return new File(dir(ctx), "download.apk");
    }

    private static File dir(android.content.Context ctx) {
        File dir = new File(ctx.getCacheDir(), "update");
        dir.mkdirs();
        return dir;
    }

    static Uri uri() {
        return Uri.parse("content://" + AUTHORITY + "/" + NAME);
    }

    @Override
    public boolean onCreate() {
        return true;
    }

    @Override
    public ParcelFileDescriptor openFile(Uri uri, String mode) throws FileNotFoundException {
        if (!NAME.equals(uri.getLastPathSegment())) throw new FileNotFoundException();
        return ParcelFileDescriptor.open(file(getContext()), ParcelFileDescriptor.MODE_READ_ONLY);
    }

    @Override
    public String getType(Uri uri) {
        return "application/vnd.android.package-archive";
    }

    @Override
    public Cursor query(Uri uri, String[] p, String s, String[] a, String o) {
        return null;
    }

    @Override
    public Uri insert(Uri uri, ContentValues v) {
        return null;
    }

    @Override
    public int delete(Uri uri, String s, String[] a) {
        return 0;
    }

    @Override
    public int update(Uri uri, ContentValues v, String s, String[] a) {
        return 0;
    }
}
