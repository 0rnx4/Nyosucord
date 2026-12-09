package app.nyosucord.manager.installer

import java.io.File
import java.io.RandomAccessFile
import java.nio.ByteBuffer
import java.nio.ByteOrder

object ArscAlign {
    private const val PAGE = 4096
    private const val EOCD_SIG = 0x06054b50
    private const val CENTRAL_SIG = 0x02014b50
    private const val LOCAL_SIG = 0x04034b50
    private const val EOCD_MIN = 22
    private const val MAX_COMMENT = 65535

    fun offsetOf(file: File, entryName: String): Long {
        RandomAccessFile(file, "r").use { raf ->
            val length = raf.length()
            if (length < EOCD_MIN) return -1
            val central = findCentralDirectory(raf, length) ?: return -1
            var pos = central.first
            val end = central.first + central.second
            while (pos + 46 <= end) {
                raf.seek(pos)
                val header = ByteArray(46)
                raf.readFully(header)
                val buffer = ByteBuffer.wrap(header).order(ByteOrder.LITTLE_ENDIAN)
                if (buffer.getInt(0) != CENTRAL_SIG) return -1
                val method = buffer.getShort(10).toInt() and 0xFFFF
                val nameLength = buffer.getShort(28).toInt() and 0xFFFF
                val extraLength = buffer.getShort(30).toInt() and 0xFFFF
                val commentLength = buffer.getShort(32).toInt() and 0xFFFF
                val localOffset = buffer.getInt(42).toLong() and 0xFFFFFFFFL
                val nameBytes = ByteArray(nameLength)
                raf.readFully(nameBytes)
                if (String(nameBytes, Charsets.UTF_8) == entryName) {
                    if (method != 0) return -2
                    return localDataStart(raf, localOffset) ?: -1
                }
                pos += 46 + nameLength + extraLength + commentLength
            }
            return -1
        }
    }

    private fun findCentralDirectory(raf: RandomAccessFile, length: Long): Pair<Long, Long>? {
        val tailSize = minOf(length, (EOCD_MIN + MAX_COMMENT).toLong()).toInt()
        val tail = ByteArray(tailSize)
        raf.seek(length - tailSize)
        raf.readFully(tail)
        val buffer = ByteBuffer.wrap(tail).order(ByteOrder.LITTLE_ENDIAN)
        var i = tailSize - EOCD_MIN
        while (i >= 0) {
            if (buffer.getInt(i) == EOCD_SIG) {
                val commentLength = buffer.getShort(i + 20).toInt() and 0xFFFF
                if (i + EOCD_MIN + commentLength == tailSize) {
                    val size = buffer.getInt(i + 12).toLong() and 0xFFFFFFFFL
                    val offset = buffer.getInt(i + 16).toLong() and 0xFFFFFFFFL
                    if (size == 0xFFFFFFFFL || offset == 0xFFFFFFFFL) return null
                    return offset to size
                }
            }
            i--
        }
        return null
    }

    private fun localDataStart(raf: RandomAccessFile, localOffset: Long): Long? {
        if (localOffset + 30 > raf.length()) return null
        raf.seek(localOffset)
        val header = ByteArray(30)
        raf.readFully(header)
        val buffer = ByteBuffer.wrap(header).order(ByteOrder.LITTLE_ENDIAN)
        if (buffer.getInt(0) != LOCAL_SIG) return null
        val nameLength = buffer.getShort(26).toInt() and 0xFFFF
        val extraLength = buffer.getShort(28).toInt() and 0xFFFF
        return localOffset + 30 + nameLength + extraLength
    }

    fun isAligned(file: File): Boolean {
        val offset = offsetOf(file, "resources.arsc")
        if (offset < 0) return false
        return offset % PAGE == 0L
    }
}
