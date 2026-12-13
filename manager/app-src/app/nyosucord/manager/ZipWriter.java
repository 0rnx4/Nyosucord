package app.nyosucord.manager;

import java.io.BufferedOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.zip.CRC32;
import java.util.zip.Deflater;

/**
 * Minimal ZIP writer for APK repacking: STORED entries can be aligned
 * (native libraries need page alignment when extractNativeLibs=false),
 * DEFLATED entries stream through a data descriptor.
 */
public final class ZipWriter implements AutoCloseable {
    private static final int DOS_TIME = 0x21; // 1980-01-01

    private static final class Central {
        String name;
        int method;
        long crc;
        long compressedSize;
        long size;
        long offset;
    }

    private final OutputStream out;
    private final List<Central> centrals = new ArrayList<>();
    private long offset;

    public ZipWriter(OutputStream out) {
        this.out = new BufferedOutputStream(out, 64 * 1024);
    }

    private void write(byte[] data, int off, int len) throws IOException {
        out.write(data, off, len);
        offset += len;
    }

    private void writeInt(int value) throws IOException {
        byte[] b = new byte[4];
        b[0] = (byte) value;
        b[1] = (byte) (value >> 8);
        b[2] = (byte) (value >> 16);
        b[3] = (byte) (value >> 24);
        write(b, 0, 4);
    }

    private void writeShort(int value) throws IOException {
        byte[] b = new byte[2];
        b[0] = (byte) value;
        b[1] = (byte) (value >> 8);
        write(b, 0, 2);
    }

    /** Write a STORED entry, aligning its data start to {@code alignment} (0 = none). */
    public void addStored(String name, byte[] data, int alignment) throws IOException {
        CRC32 crc = new CRC32();
        crc.update(data);
        Central central = new Central();
        central.name = name;
        central.method = 0;
        central.crc = crc.getValue();
        central.compressedSize = data.length;
        central.size = data.length;
        central.offset = offset;
        byte[] nameBytes = name.getBytes(StandardCharsets.UTF_8);
        int extraLength = 0;
        if (alignment > 1) {
            long dataStart = offset + 30 + nameBytes.length;
            long padding = (alignment - (dataStart % alignment)) % alignment;
            // Extra field needs at least 4 bytes of header; grow by one
            // alignment step if the padding cannot hold it.
            if (padding > 0 && padding < 4) padding += alignment;
            extraLength = (int) padding;
        }
        writeInt(0x04034b50);
        writeShort(20);
        writeShort(0x800); // UTF-8 names
        writeShort(0);
        writeShort(DOS_TIME);
        writeShort(DOS_TIME);
        writeInt((int) central.crc);
        writeInt(data.length);
        writeInt(data.length);
        writeShort(nameBytes.length);
        writeShort(extraLength);
        write(nameBytes, 0, nameBytes.length);
        if (extraLength > 0) {
            writeShort(0xd935); // alignment extra field id used by zipalign
            writeShort(extraLength - 4);
            byte[] pad = new byte[extraLength - 4];
            write(pad, 0, pad.length);
        }
        write(data, 0, data.length);
        centrals.add(central);
    }

    /** Stream a DEFLATED entry from {@code in} (not closed here). */
    public void addDeflated(String name, InputStream in) throws IOException {
        Central central = new Central();
        central.name = name;
        central.method = 8;
        central.offset = offset;
        byte[] nameBytes = name.getBytes(StandardCharsets.UTF_8);
        writeInt(0x04034b50);
        writeShort(20);
        writeShort(0x808); // UTF-8 names + data descriptor
        writeShort(8);
        writeShort(DOS_TIME);
        writeShort(DOS_TIME);
        writeInt(0);
        writeInt(0);
        writeInt(0);
        writeShort(nameBytes.length);
        writeShort(0);
        write(nameBytes, 0, nameBytes.length);

        CRC32 crc = new CRC32();
        Deflater deflater = new Deflater(Deflater.DEFAULT_COMPRESSION, true);
        byte[] input = new byte[64 * 1024];
        byte[] output = new byte[64 * 1024];
        long size = 0;
        long compressed = 0;
        int read;
        while ((read = in.read(input)) >= 0) {
            if (read == 0) continue;
            crc.update(input, 0, read);
            size += read;
            deflater.setInput(input, 0, read);
            while (!deflater.needsInput()) {
                int produced = deflater.deflate(output);
                if (produced > 0) {
                    write(output, 0, produced);
                    compressed += produced;
                }
            }
        }
        deflater.finish();
        while (!deflater.finished()) {
            int produced = deflater.deflate(output);
            if (produced > 0) {
                write(output, 0, produced);
                compressed += produced;
            }
        }
        deflater.end();
        central.crc = crc.getValue();
        central.compressedSize = compressed;
        central.size = size;
        writeInt(0x08074b50);
        writeInt((int) central.crc);
        writeInt((int) compressed);
        writeInt((int) size);
        centrals.add(central);
    }

    public void addDeflated(String name, byte[] data) throws IOException {
        addDeflated(name, new java.io.ByteArrayInputStream(data));
    }

    @Override
    public void close() throws IOException {
        long centralStart = offset;
        for (Central central : centrals) {
            byte[] nameBytes = central.name.getBytes(StandardCharsets.UTF_8);
            writeInt(0x02014b50);
            writeShort(20); // version made by
            writeShort(20); // version needed
            writeShort(central.method == 8 ? 0x808 : 0x800);
            writeShort(central.method);
            writeShort(DOS_TIME);
            writeShort(DOS_TIME);
            writeInt((int) central.crc);
            writeInt((int) central.compressedSize);
            writeInt((int) central.size);
            writeShort(nameBytes.length);
            writeShort(0); // extra
            writeShort(0); // comment
            writeShort(0); // disk
            writeShort(0); // internal attrs
            writeInt(0); // external attrs
            writeInt((int) central.offset);
            write(nameBytes, 0, nameBytes.length);
        }
        long centralSize = offset - centralStart;
        writeInt(0x06054b50);
        writeShort(0);
        writeShort(0);
        writeShort(centrals.size());
        writeShort(centrals.size());
        writeInt((int) centralSize);
        writeInt((int) centralStart);
        writeShort(0);
        out.flush();
        out.close();
    }
}
