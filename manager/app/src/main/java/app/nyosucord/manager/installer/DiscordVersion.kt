package app.nyosucord.manager.installer

enum class DiscordChannel {
    STABLE,
    BETA,
    ALPHA
}

data class DiscordVersion(val code: Int, val channel: DiscordChannel) {

    fun isSupported(): Boolean = code <= maxSupported(channel)

    companion object {
        fun maxSupported(channel: DiscordChannel): Int = when (channel) {
            DiscordChannel.STABLE -> 349009
            DiscordChannel.BETA -> 349107
            DiscordChannel.ALPHA -> 349201
        }

        fun parse(raw: String, channel: DiscordChannel): DiscordVersion? {
            val digits = raw.trim().filter { it.isDigit() }
            if (digits.isEmpty()) return null
            val code = digits.toIntOrNull() ?: return null
            return DiscordVersion(code, channel)
        }
    }
}
