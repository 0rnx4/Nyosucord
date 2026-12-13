package app.nyosucord.manager;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;

/**
 * Minimal binary AndroidManifest.xml editor.
 *
 * Only does what the patcher needs: read the package name and the
 * application element's android:name / android:appComponentFactory,
 * and set appComponentFactory to the Nyosucord loader factory.
 * Strings are only ever appended to the pool, so every existing
 * string index stays valid.
 */
public final class AxmlEditor {
    private static final int CHUNK_STRING_POOL = 0x0001;
    private static final int CHUNK_XML = 0x0003;
    private static final int CHUNK_START_ELEMENT = 0x0102;
    private static final String ANDROID_NS = "http://schemas.android.com/apk/res/android";

    private final List<String> strings = new ArrayList<>();
    private final List<byte[]> chunks = new ArrayList<>(); // chunks after the string pool
    private int stringPoolIndex = -1;

    private AxmlEditor() {
    }

    public static AxmlEditor parse(byte[] data) throws IOException {
        ByteBuffer buf = ByteBuffer.wrap(data).order(ByteOrder.LITTLE_ENDIAN);
        if (data.length < 8 || (buf.getShort(0) & 0xffff) != CHUNK_XML) {
            throw new IOException("not a binary AndroidManifest.xml");
        }
        AxmlEditor editor = new AxmlEditor();
        int offset = buf.getShort(2) & 0xffff;
        while (offset + 8 <= data.length) {
            int type = buf.getShort(offset) & 0xffff;
            int size = buf.getInt(offset + 4);
            if (size < 8 || offset + size > data.length) {
                throw new IOException("corrupt manifest chunk at " + offset);
            }
            byte[] chunk = new byte[size];
            System.arraycopy(data, offset, chunk, 0, size);
            if (type == CHUNK_STRING_POOL && editor.stringPoolIndex < 0) {
                editor.readStringPool(chunk);
                editor.stringPoolIndex = editor.chunks.size();
            }
            editor.chunks.add(chunk);
            offset += size;
        }
        if (editor.stringPoolIndex < 0) throw new IOException("manifest has no string pool");
        return editor;
    }

    private void readStringPool(byte[] chunk) {
        ByteBuffer buf = ByteBuffer.wrap(chunk).order(ByteOrder.LITTLE_ENDIAN);
        int count = buf.getInt(8);
        int flags = buf.getInt(16);
        int stringsStart = buf.getInt(20);
        boolean utf8 = (flags & 0x100) != 0;
        for (int i = 0; i < count; i++) {
            int at = stringsStart + buf.getInt(28 + i * 4);
            strings.add(utf8 ? readUtf8String(chunk, at) : readUtf16String(chunk, at));
        }
    }

    private static String readUtf8String(byte[] data, int at) {
        int pos = at;
        int[] len = readUtf8Length(data, pos);
        pos += len[1];
        int[] byteLen = readUtf8Length(data, pos);
        pos += byteLen[1];
        return new String(data, pos, byteLen[0], StandardCharsets.UTF_8);
    }

    private static int[] readUtf8Length(byte[] data, int at) {
        int first = data[at] & 0xff;
        if ((first & 0x80) == 0) return new int[]{first, 1};
        return new int[]{((first & 0x7f) << 8) | (data[at + 1] & 0xff), 2};
    }

    private static String readUtf16String(byte[] data, int at) {
        ByteBuffer buf = ByteBuffer.wrap(data).order(ByteOrder.LITTLE_ENDIAN);
        int len = buf.getShort(at) & 0xffff;
        int pos = at + 2;
        if ((len & 0x8000) != 0) {
            len = ((len & 0x7fff) << 16) | (buf.getShort(pos) & 0xffff);
            pos += 2;
        }
        return new String(data, pos, len * 2, StandardCharsets.UTF_16LE);
    }

    private int stringIndex(String value) {
        int index = strings.indexOf(value);
        if (index >= 0) return index;
        strings.add(value);
        return strings.size() - 1;
    }

    /** Attribute lookup on the first element with the given name. */
    private static final class Attr {
        int chunkIndex;
        int attrOffset; // offset of the attribute inside its chunk
        String value;
    }

    private Attr findAttribute(String elementName, String attrName) {
        for (int c = 0; c < chunks.size(); c++) {
            byte[] chunk = chunks.get(c);
            ByteBuffer buf = ByteBuffer.wrap(chunk).order(ByteOrder.LITTLE_ENDIAN);
            if ((buf.getShort(0) & 0xffff) != CHUNK_START_ELEMENT) continue;
            int nameIndex = buf.getInt(20);
            if (nameIndex < 0 || nameIndex >= strings.size()) continue;
            if (!elementName.equals(strings.get(nameIndex))) continue;
            int attrStart = buf.getShort(24) & 0xffff;
            int attrSize = buf.getShort(26) & 0xffff;
            int attrCount = buf.getShort(28) & 0xffff;
            for (int i = 0; i < attrCount; i++) {
                int at = 16 + attrStart + i * attrSize;
                int ns = buf.getInt(at);
                int name = buf.getInt(at + 4);
                if (name < 0 || name >= strings.size()) continue;
                if (!attrName.equals(strings.get(name))) continue;
                boolean androidNs = ns >= 0 && ns < strings.size()
                        && ANDROID_NS.equals(strings.get(ns));
                if (!androidNs && ns != -1) continue;
                Attr attr = new Attr();
                attr.chunkIndex = c;
                attr.attrOffset = at;
                int raw = buf.getInt(at + 8);
                int dataType = chunk[at + 15] & 0xff;
                int data = buf.getInt(at + 16);
                int valueIndex = raw >= 0 ? raw : (dataType == 0x03 ? data : -1);
                attr.value = valueIndex >= 0 && valueIndex < strings.size()
                        ? strings.get(valueIndex) : null;
                return attr;
            }
            return null; // element found, attribute absent
        }
        return null;
    }

    private boolean hasElement(String elementName) {
        for (byte[] chunk : chunks) {
            ByteBuffer buf = ByteBuffer.wrap(chunk).order(ByteOrder.LITTLE_ENDIAN);
            if ((buf.getShort(0) & 0xffff) != CHUNK_START_ELEMENT) continue;
            int nameIndex = buf.getInt(20);
            if (nameIndex >= 0 && nameIndex < strings.size()
                    && elementName.equals(strings.get(nameIndex))) {
                return true;
            }
        }
        return false;
    }

    public String packageName() {
        Attr attr = findAttribute("manifest", "package");
        return attr == null ? null : attr.value;
    }

    public boolean hasApplicationElement() {
        return hasElement("application");
    }

    public String applicationName() {
        Attr attr = findAttribute("application", "name");
        return attr == null ? null : attr.value;
    }

    public String appComponentFactory() {
        Attr attr = findAttribute("application", "appComponentFactory");
        return attr == null ? null : attr.value;
    }

    public String splitName() {
        Attr attr = findAttribute("manifest", "split");
        return attr == null ? null : attr.value;
    }

    /** Set application android:appComponentFactory, adding the attribute if absent. */
    public void setAppComponentFactory(String className) throws IOException {
        int valueIndex = stringIndex(className);
        Attr existing = findAttribute("application", "appComponentFactory");
        if (existing != null) {
            byte[] chunk = chunks.get(existing.chunkIndex);
            ByteBuffer buf = ByteBuffer.wrap(chunk).order(ByteOrder.LITTLE_ENDIAN);
            buf.putInt(existing.attrOffset + 8, valueIndex);
            chunk[existing.attrOffset + 15] = 0x03; // TYPE_STRING
            buf.putInt(existing.attrOffset + 16, valueIndex);
            return;
        }
        int nsIndex = stringIndex(ANDROID_NS);
        int nameIndex = stringIndex("appComponentFactory");
        for (int c = 0; c < chunks.size(); c++) {
            byte[] chunk = chunks.get(c);
            ByteBuffer buf = ByteBuffer.wrap(chunk).order(ByteOrder.LITTLE_ENDIAN);
            if ((buf.getShort(0) & 0xffff) != CHUNK_START_ELEMENT) continue;
            int elementName = buf.getInt(20);
            if (elementName < 0 || elementName >= strings.size()) continue;
            if (!"application".equals(strings.get(elementName))) continue;
            int attrStart = buf.getShort(24) & 0xffff;
            int attrSize = buf.getShort(26) & 0xffff;
            int attrCount = buf.getShort(28) & 0xffff;
            int insertAt = 16 + attrStart + attrCount * attrSize;
            byte[] grown = new byte[chunk.length + 20];
            System.arraycopy(chunk, 0, grown, 0, insertAt);
            System.arraycopy(chunk, insertAt, grown, insertAt + 20, chunk.length - insertAt);
            ByteBuffer out = ByteBuffer.wrap(grown).order(ByteOrder.LITTLE_ENDIAN);
            out.putInt(4, grown.length);
            out.putShort(28, (short) (attrCount + 1));
            out.putInt(insertAt, nsIndex);
            out.putInt(insertAt + 4, nameIndex);
            out.putInt(insertAt + 8, valueIndex);
            out.putShort(insertAt + 12, (short) 8); // typed value size
            grown[insertAt + 14] = 0;
            grown[insertAt + 15] = 0x03;
            out.putInt(insertAt + 16, valueIndex);
            chunks.set(c, grown);
            return;
        }
        throw new IOException("manifest has no application element");
    }

    /**
     * Rename the package so the patched app installs alongside the
     * original instead of replacing it. Rewrites the manifest package
     * attribute and every string that is the old package name or starts
     * with it (provider authorities, custom permissions, intent
     * actions), which would otherwise collide with the original app.
     */
    public int renamePackage(String oldPackage, String newPackage) {
        // Class names (application/activity/service/...) also start with
        // the package name but must NOT be renamed: the classes keep
        // their original names inside the dex.
        java.util.Set<Integer> protectedIndices = new java.util.HashSet<>();
        String[] classElements = {
            "application", "activity", "activity-alias", "service",
            "receiver", "provider", "instrumentation"
        };
        for (String element : classElements) {
            collectAttributeValueIndices(element, "name", protectedIndices);
            collectAttributeValueIndices(element, "targetActivity", protectedIndices);
        }
        int changed = 0;
        for (int i = 0; i < strings.size(); i++) {
            if (protectedIndices.contains(i)) continue;
            String value = strings.get(i);
            if (value.equals(oldPackage)) {
                strings.set(i, newPackage);
                changed++;
            } else if (value.startsWith(oldPackage + ".")
                    || value.startsWith(oldPackage + ":")) {
                strings.set(i, newPackage + value.substring(oldPackage.length()));
                changed++;
            }
        }
        return changed;
    }

    private void collectAttributeValueIndices(
            String elementName, String attrName, java.util.Set<Integer> out) {
        for (byte[] chunk : chunks) {
            ByteBuffer buf = ByteBuffer.wrap(chunk).order(ByteOrder.LITTLE_ENDIAN);
            if ((buf.getShort(0) & 0xffff) != CHUNK_START_ELEMENT) continue;
            int nameIndex = buf.getInt(20);
            if (nameIndex < 0 || nameIndex >= strings.size()) continue;
            if (!elementName.equals(strings.get(nameIndex))) continue;
            int attrStart = buf.getShort(24) & 0xffff;
            int attrSize = buf.getShort(26) & 0xffff;
            int attrCount = buf.getShort(28) & 0xffff;
            for (int i = 0; i < attrCount; i++) {
                int at = 16 + attrStart + i * attrSize;
                int name = buf.getInt(at + 4);
                if (name < 0 || name >= strings.size()) continue;
                if (!attrName.equals(strings.get(name))) continue;
                int raw = buf.getInt(at + 8);
                if (raw >= 0) out.add(raw);
                int dataType = chunk[at + 15] & 0xff;
                int data = buf.getInt(at + 16);
                if (dataType == 0x03 && data >= 0) out.add(data);
            }
        }
    }

    public byte[] toBytes() throws IOException {
        byte[] pool = buildStringPool();
        chunks.set(stringPoolIndex, pool);
        int total = 8;
        for (byte[] chunk : chunks) total += chunk.length;
        ByteArrayOutputStream out = new ByteArrayOutputStream(total);
        ByteBuffer header = ByteBuffer.allocate(8).order(ByteOrder.LITTLE_ENDIAN);
        header.putShort((short) CHUNK_XML);
        header.putShort((short) 8);
        header.putInt(total);
        out.write(header.array());
        for (byte[] chunk : chunks) out.write(chunk);
        return out.toByteArray();
    }

    private byte[] buildStringPool() throws IOException {
        ByteArrayOutputStream data = new ByteArrayOutputStream();
        int[] offsets = new int[strings.size()];
        for (int i = 0; i < strings.size(); i++) {
            offsets[i] = data.size();
            String value = strings.get(i);
            int len = value.length();
            if (len >= 0x8000) {
                writeShort(data, 0x8000 | (len >> 16));
                writeShort(data, len & 0xffff);
            } else {
                writeShort(data, len);
            }
            data.write(value.getBytes(StandardCharsets.UTF_16LE));
            writeShort(data, 0);
        }
        while (data.size() % 4 != 0) data.write(0);
        int headerSize = 28;
        int stringsStart = headerSize + offsets.length * 4;
        int total = stringsStart + data.size();
        ByteBuffer buf = ByteBuffer.allocate(total).order(ByteOrder.LITTLE_ENDIAN);
        buf.putShort((short) CHUNK_STRING_POOL);
        buf.putShort((short) headerSize);
        buf.putInt(total);
        buf.putInt(strings.size());
        buf.putInt(0); // style count
        buf.putInt(0); // flags: UTF-16, unsorted
        buf.putInt(stringsStart);
        buf.putInt(0); // styles start
        for (int offset : offsets) buf.putInt(offset);
        buf.put(data.toByteArray());
        return buf.array();
    }

    private static void writeShort(ByteArrayOutputStream out, int value) {
        out.write(value & 0xff);
        out.write((value >> 8) & 0xff);
    }
}
