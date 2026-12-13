package app.nyosucord.manager;

import android.app.Activity;
import android.app.PendingIntent;
import android.content.Intent;
import android.content.pm.PackageInstaller;
import android.database.Cursor;
import android.net.Uri;
import android.os.Bundle;
import android.provider.OpenableColumns;
import android.provider.Settings;
import android.view.ViewGroup;
import android.widget.Button;
import android.widget.CheckBox;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.List;

public class MainActivity extends Activity {
    private static final int REQUEST_PICK_APK = 1;
    private TextView logView;
    private Button patchButton;
    private CheckBox coexistBox;
    private Button installButton;
    private final List<File> pickedApks = new ArrayList<>();
    private List<File> patchedApks = new ArrayList<>();

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        int pad = (int) (16 * getResources().getDisplayMetrics().density);
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setPadding(pad, pad, pad, pad);

        TextView title = new TextView(this);
        title.setText("Nyosucord Manager");
        title.setTextSize(24);
        root.addView(title);

        TextView description = new TextView(this);
        description.setText("DiscordのAPKを選んでパッチします。split APKがある場合は全部まとめて選んでください。");
        root.addView(description);

        coexistBox = new CheckBox(this);
        coexistBox.setText("元のDiscordと共存する（消さなくていい）");
        coexistBox.setChecked(true);
        root.addView(coexistBox);

        Button pickButton = new Button(this);
        pickButton.setText("Discord APKを選ぶ");
        pickButton.setOnClickListener(v -> pickApks());
        root.addView(pickButton);

        patchButton = new Button(this);
        patchButton.setText("パッチする");
        patchButton.setEnabled(false);
        patchButton.setOnClickListener(v -> runPatch());
        root.addView(patchButton);

        installButton = new Button(this);
        installButton.setText("パッチ済みをインストール");
        installButton.setEnabled(false);
        installButton.setOnClickListener(v -> installPatched());
        root.addView(installButton);

        ScrollView scroll = new ScrollView(this);
        logView = new TextView(this);
        logView.setTextIsSelectable(true);
        scroll.addView(logView);
        root.addView(scroll, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));
        setContentView(root);
        log("準備完了");
    }

    private void log(String message) {
        runOnUiThread(() -> logView.append(message + "\n"));
    }

    private void pickApks() {
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        intent.setType("*/*");
        intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        startActivityForResult(intent, REQUEST_PICK_APK);
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode != REQUEST_PICK_APK || resultCode != RESULT_OK || data == null) return;
        List<Uri> uris = new ArrayList<>();
        if (data.getClipData() != null) {
            for (int i = 0; i < data.getClipData().getItemCount(); i++) {
                uris.add(data.getClipData().getItemAt(i).getUri());
            }
        } else if (data.getData() != null) {
            uris.add(data.getData());
        }
        if (uris.isEmpty()) return;
        patchButton.setEnabled(false);
        new Thread(() -> {
            try {
                File dir = new File(getCacheDir(), "picked");
                deleteRecursively(dir);
                if (!dir.mkdirs()) throw new java.io.IOException("作業フォルダを作れません");
                List<File> copied = new ArrayList<>();
                for (Uri uri : uris) {
                    String name = displayName(uri);
                    if (name == null || !name.toLowerCase().endsWith(".apk")) {
                        name = "picked-" + copied.size() + ".apk";
                    }
                    File out = new File(dir, name);
                    try (InputStream in = getContentResolver().openInputStream(uri);
                         OutputStream fileOut = new FileOutputStream(out)) {
                        if (in == null) throw new java.io.IOException(name + " を開けません");
                        byte[] buffer = new byte[64 * 1024];
                        int read;
                        while ((read = in.read(buffer)) >= 0) {
                            if (read > 0) fileOut.write(buffer, 0, read);
                        }
                    }
                    copied.add(out);
                    log("選択: " + name + " (" + out.length() + " bytes)");
                }
                pickedApks.clear();
                pickedApks.addAll(copied);
                runOnUiThread(() -> patchButton.setEnabled(true));
            } catch (Exception e) {
                log("エラー: " + e.getMessage());
            }
        }).start();
    }

    private String displayName(Uri uri) {
        try (Cursor cursor = getContentResolver().query(uri, null, null, null, null)) {
            if (cursor != null && cursor.moveToFirst()) {
                int index = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                if (index >= 0) return cursor.getString(index);
            }
        } catch (Exception ignored) {
        }
        return null;
    }

    private void runPatch() {
        patchButton.setEnabled(false);
        installButton.setEnabled(false);
        new Thread(() -> {
            try {
                File outDir = new File(getExternalFilesDir(null), "patched");
                deleteRecursively(outDir);
                Patcher patcher = new Patcher(this, this::log);
                patchedApks = patcher.patchAll(new ArrayList<>(pickedApks), outDir, coexistBox.isChecked());
                log("パッチ完了。保存先: " + outDir.getAbsolutePath());
                runOnUiThread(() -> installButton.setEnabled(true));
            } catch (Exception e) {
                log("パッチ失敗: " + e);
            } finally {
                runOnUiThread(() -> patchButton.setEnabled(true));
            }
        }).start();
    }

    private void installPatched() {
        if (patchedApks.isEmpty()) return;
        if (!getPackageManager().canRequestPackageInstalls()) {
            Toast.makeText(this, "不明なアプリのインストールを許可してください", Toast.LENGTH_LONG).show();
            startActivity(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                    Uri.parse("package:" + getPackageName())));
            return;
        }
        new Thread(() -> {
            try {
                PackageInstaller installer = getPackageManager().getPackageInstaller();
                PackageInstaller.SessionParams params = new PackageInstaller.SessionParams(
                        PackageInstaller.SessionParams.MODE_FULL_INSTALL);
                int sessionId = installer.createSession(params);
                try (PackageInstaller.Session session = installer.openSession(sessionId)) {
                    for (File apk : patchedApks) {
                        try (InputStream in = new FileInputStream(apk);
                             OutputStream out = session.openWrite(apk.getName(), 0, apk.length())) {
                            byte[] buffer = new byte[64 * 1024];
                            int read;
                            while ((read = in.read(buffer)) >= 0) {
                                if (read > 0) out.write(buffer, 0, read);
                            }
                            session.fsync(out);
                        }
                    }
                    Intent callback = new Intent(this, InstallReceiver.class);
                    PendingIntent pending = PendingIntent.getBroadcast(this, sessionId, callback,
                            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_MUTABLE);
                    session.commit(pending.getIntentSender());
                    log("インストールを開始しました");
                }
            } catch (Exception e) {
                log("インストール失敗: " + e);
            }
        }).start();
    }

    private static void deleteRecursively(File file) {
        if (file == null || !file.exists()) return;
        File[] children = file.listFiles();
        if (children != null) {
            for (File child : children) deleteRecursively(child);
        }
        //noinspection ResultOfMethodCallIgnored
        file.delete();
    }
}
