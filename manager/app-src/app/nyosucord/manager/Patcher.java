package app.nyosucord.manager;

import android.content.Context;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;

import com.android.apksig.ApkSigner;

import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.math.BigInteger;
import java.nio.charset.StandardCharsets;
import java.security.KeyPairGenerator;
import java.security.KeyStore;
import java.security.PrivateKey;
import java.security.cert.X509Certificate;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Enumeration;
import java.util.List;
import java.util.zip.ZipEntry;
import java.util.zip.ZipFile;

import javax.security.auth.x500.X500Principal;

/**
 * Patches a Discord APK (plus any split APKs) for Nyosucord:
 * injects the loader dex and the JS bundle into the base APK, points
 * appComponentFactory at the loader, and re-signs everything with one
 * device-generated key so base and splits still match each other.
 */
public final class Patcher {
    public static final String LOADER_FACTORY = "app.nyosucord.loader.NyosuComponentFactory";
    private static final String KEY_ALIAS = "nyosucord-signing";

    public interface Log {
        void line(String message);
    }

    private final Context context;
    private final Log log;

    public Patcher(Context context, Log log) {
        this.context = context;
        this.log = log;
    }

    public static final class ApkInfo {
        public File file;
        public String packageName;
        public String splitName;
        public boolean isBase;
    }

    public ApkInfo inspect(File apk) throws IOException {
        try (ZipFile zip = new ZipFile(apk)) {
            ZipEntry manifestEntry = zip.getEntry("AndroidManifest.xml");
            if (manifestEntry == null) throw new IOException(apk.getName() + ": AndroidManifest.xml がありません");
            byte[] manifestBytes = readAll(zip.getInputStream(manifestEntry));
            AxmlEditor editor = AxmlEditor.parse(manifestBytes);
            ApkInfo info = new ApkInfo();
            info.file = apk;
            info.packageName = editor.packageName();
            info.splitName = editor.splitName();
            info.isBase = editor.hasApplicationElement() && info.splitName == null;
            return info;
        }
    }

    /**
     * Patch + sign all APKs into {@code outDir}; returns the output files.
     * When {@code coexist} is true the package is renamed so the patched
     * app installs alongside the original Discord (no uninstall needed).
     */
    public List<File> patchAll(List<File> apks, File outDir, boolean coexist) throws Exception {
        if (apks.isEmpty()) throw new IOException("APKが選択されていません");
        List<ApkInfo> infos = new ArrayList<>();
        ApkInfo base = null;
        for (File apk : apks) {
            ApkInfo info = inspect(apk);
            log.line(apk.getName() + ": package=" + info.packageName
                    + (info.splitName != null ? " split=" + info.splitName : "")
                    + (info.isBase ? " (base)" : ""));
            if (info.packageName == null) {
                throw new IOException(apk.getName() + ": パッケージ名が読めません");
            }
            if (info.isBase) {
                if (base != null) throw new IOException("base APKが複数あります");
                base = info;
            }
            infos.add(info);
        }
        if (base == null) throw new IOException("base APKがありません（splitだけでは使えません）");
        for (ApkInfo info : infos) {
            if (!base.packageName.equals(info.packageName)) {
                throw new IOException("パッケージが一致しません: " + info.file.getName());
            }
        }
        if (!"com.discord".equals(base.packageName)) {
            log.line("警告: Discord以外のAPKです (" + base.packageName + ")");
        }

        byte[] loaderDex = readAsset("loader.dex");
        byte[] bundleJs = readAsset("bundle.js");
        log.line("loader " + loaderDex.length + " bytes / bundle " + bundleJs.length + " bytes");

        if (!outDir.exists() && !outDir.mkdirs()) throw new IOException("出力先を作れません");
        List<File> outputs = new ArrayList<>();
        for (ApkInfo info : infos) {
            File unsigned = new File(outDir, info.file.getName() + ".unsigned");
            File signed = new File(outDir, "nyosucord-" + info.file.getName());
            String renamedPackage = coexist ? base.packageName + ".nyosucord" : null;
            if (info.isBase) {
                rewriteBase(info.file, unsigned, loaderDex, bundleJs,
                        base.packageName, renamedPackage);
            } else {
                rewriteSplit(info.file, unsigned, base.packageName, renamedPackage);
            }
            if (renamedPackage != null && info.isBase) {
                log.line("共存モード: " + base.packageName + " -> " + renamedPackage);
            }
            sign(unsigned, signed);
            //noinspection ResultOfMethodCallIgnored
            unsigned.delete();
            log.line("完了: " + signed.getName() + " (" + signed.length() + " bytes)");
            outputs.add(signed);
        }
        return outputs;
    }

    private void rewriteBase(File input, File output, byte[] loaderDex, byte[] bundleJs,
                             String oldPackage, String renamedPackage)
            throws IOException {
        try (ZipFile zip = new ZipFile(input);
             OutputStream fileOut = new FileOutputStream(output);
             ZipWriter writer = new ZipWriter(fileOut)) {
            int maxDex = 1;
            Enumeration<? extends ZipEntry> entries = zip.entries();
            List<ZipEntry> all = new ArrayList<>();
            while (entries.hasMoreElements()) {
                ZipEntry entry = entries.nextElement();
                all.add(entry);
                Integer dexNumber = dexNumber(entry.getName());
                if (dexNumber != null) maxDex = Math.max(maxDex, dexNumber);
            }
            String loaderDexName = "classes" + (maxDex + 1) + ".dex";
            String originalFactory = "";
            for (ZipEntry entry : all) {
                String name = entry.getName();
                if (isSignatureEntry(name)) continue;
                if (name.startsWith("assets/nyosucord/")) continue;
                if (name.equals(loaderDexName)) continue;
                if (name.equals("AndroidManifest.xml")) {
                    byte[] manifestBytes = readAll(zip.getInputStream(entry));
                    AxmlEditor editor = AxmlEditor.parse(manifestBytes);
                    String existing = editor.appComponentFactory();
                    originalFactory = existing == null ? "" : existing;
                    if (LOADER_FACTORY.equals(existing)) {
                        throw new IOException("このAPKは既にパッチ済みです");
                    }
                    editor.setAppComponentFactory(LOADER_FACTORY);
                    if (renamedPackage != null) {
                        int changed = editor.renamePackage(oldPackage, renamedPackage);
                        log.line("package rename: " + changed + " strings");
                    }
                    writer.addDeflated(name, editor.toBytes());
                    log.line("manifest: appComponentFactory -> " + LOADER_FACTORY
                            + (originalFactory.isEmpty() ? "" : " (元: " + originalFactory + ")"));
                    continue;
                }
                copyEntry(zip, entry, writer, oldPackage, renamedPackage);
            }
            writer.addDeflated(loaderDexName, loaderDex);
            writer.addDeflated("assets/nyosucord/bundle.js", bundleJs);
            writer.addDeflated("assets/nyosucord/original-factory.txt",
                    originalFactory.getBytes(StandardCharsets.UTF_8));
            log.line("注入: " + loaderDexName + " + assets/nyosucord/bundle.js");
        }
    }

    private void rewriteSplit(File input, File output,
                              String oldPackage, String renamedPackage) throws IOException {
        try (ZipFile zip = new ZipFile(input);
             OutputStream fileOut = new FileOutputStream(output);
             ZipWriter writer = new ZipWriter(fileOut)) {
            Enumeration<? extends ZipEntry> entries = zip.entries();
            while (entries.hasMoreElements()) {
                ZipEntry entry = entries.nextElement();
                String name = entry.getName();
                if (isSignatureEntry(name)) continue;
                if (renamedPackage != null && name.equals("AndroidManifest.xml")) {
                    AxmlEditor editor = AxmlEditor.parse(readAll(zip.getInputStream(entry)));
                    editor.renamePackage(oldPackage, renamedPackage);
                    writer.addDeflated(name, editor.toBytes());
                    continue;
                }
                copyEntry(zip, entry, writer, oldPackage, renamedPackage);
            }
        }
    }

    private void copyEntry(ZipFile zip, ZipEntry entry, ZipWriter writer,
                           String oldPackage, String renamedPackage) throws IOException {
        String name = entry.getName();
        if (entry.isDirectory()) return;
        if (renamedPackage != null && name.equals("resources.arsc")) {
            byte[] arsc = readAll(zip.getInputStream(entry));
            byte[] renamed = renameArscPackage(arsc, oldPackage, renamedPackage);
            writer.addStored(name, renamed, 4);
            return;
        }
        if (entry.getMethod() == ZipEntry.STORED) {
            byte[] data = readAll(zip.getInputStream(entry));
            int alignment = name.endsWith(".so") ? 4096 : 4;
            writer.addStored(name, data, alignment);
        } else {
            try (InputStream in = zip.getInputStream(entry)) {
                writer.addDeflated(name, in);
            }
        }
    }

    /**
     * resources.arsc stores the package name in each ResTable_package
     * chunk (UTF-16, 128 chars). Rename it to match the manifest, or
     * resource lookup by package name breaks in coexist mode.
     */
    static byte[] renameArscPackage(byte[] arsc, String oldPackage, String newPackage) {
        if (newPackage.length() > 127) return arsc;
        java.nio.ByteBuffer buf = java.nio.ByteBuffer.wrap(arsc)
                .order(java.nio.ByteOrder.LITTLE_ENDIAN);
        if (arsc.length < 12 || (buf.getShort(0) & 0xffff) != 0x0002) return arsc;
        int offset = buf.getShort(2) & 0xffff;
        while (offset + 8 <= arsc.length) {
            int type = buf.getShort(offset) & 0xffff;
            int size = buf.getInt(offset + 4);
            if (size < 8 || offset + size > arsc.length) break;
            if (type == 0x0200 && size >= 12 + 256) {
                int nameAt = offset + 12;
                String current = new String(arsc, nameAt, 256,
                        java.nio.charset.StandardCharsets.UTF_16LE).split("\0")[0];
                if (current.equals(oldPackage)) {
                    for (int i = 0; i < 256; i++) arsc[nameAt + i] = 0;
                    byte[] encoded = newPackage.getBytes(
                            java.nio.charset.StandardCharsets.UTF_16LE);
                    System.arraycopy(encoded, 0, arsc, nameAt, encoded.length);
                }
            }
            offset += size;
        }
        return arsc;
    }

    private static Integer dexNumber(String name) {
        if (name.equals("classes.dex")) return 1;
        if (name.startsWith("classes") && name.endsWith(".dex")) {
            try {
                return Integer.parseInt(name.substring(7, name.length() - 4));
            } catch (NumberFormatException ignored) {
                return null;
            }
        }
        return null;
    }

    private static boolean isSignatureEntry(String name) {
        if (!name.startsWith("META-INF/")) return false;
        String upper = name.toUpperCase();
        return upper.endsWith(".SF") || upper.endsWith(".RSA") || upper.endsWith(".DSA")
                || upper.endsWith(".EC") || upper.equals("META-INF/MANIFEST.MF");
    }

    private void sign(File unsigned, File signed) throws Exception {
        KeyStore keyStore = KeyStore.getInstance("AndroidKeyStore");
        keyStore.load(null);
        if (!keyStore.containsAlias(KEY_ALIAS)) {
            log.line("署名鍵を生成中...");
            KeyPairGenerator generator = KeyPairGenerator.getInstance(
                    KeyProperties.KEY_ALGORITHM_RSA, "AndroidKeyStore");
            generator.initialize(new KeyGenParameterSpec.Builder(
                    KEY_ALIAS, KeyProperties.PURPOSE_SIGN)
                    .setKeySize(2048)
                    .setDigests(KeyProperties.DIGEST_SHA256)
                    .setSignaturePaddings(KeyProperties.SIGNATURE_PADDING_RSA_PKCS1)
                    .setCertificateSubject(new X500Principal("CN=Nyosucord"))
                    .setCertificateSerialNumber(BigInteger.ONE)
                    .setCertificateNotBefore(new java.util.Date())
                    .setCertificateNotAfter(new java.util.Date(
                            System.currentTimeMillis() + 30L * 365 * 24 * 60 * 60 * 1000))
                    .build());
            generator.generateKeyPair();
        }
        PrivateKey privateKey = (PrivateKey) keyStore.getKey(KEY_ALIAS, null);
        X509Certificate cert = (X509Certificate) keyStore.getCertificate(KEY_ALIAS);
        ApkSigner.SignerConfig signerConfig = new ApkSigner.SignerConfig.Builder(
                "NYOSUCORD", privateKey, Collections.singletonList(cert)).build();
        new ApkSigner.Builder(Collections.singletonList(signerConfig))
                .setInputApk(unsigned)
                .setOutputApk(signed)
                .setV1SigningEnabled(true)
                .setV2SigningEnabled(true)
                .setV3SigningEnabled(true)
                .build()
                .sign();
    }

    private byte[] readAsset(String name) throws IOException {
        try (InputStream in = context.getAssets().open(name)) {
            return readAll(in);
        }
    }

    static byte[] readAll(InputStream in) throws IOException {
        java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream();
        byte[] buffer = new byte[64 * 1024];
        int read;
        while ((read = in.read(buffer)) >= 0) {
            if (read > 0) out.write(buffer, 0, read);
        }
        return out.toByteArray();
    }
}
