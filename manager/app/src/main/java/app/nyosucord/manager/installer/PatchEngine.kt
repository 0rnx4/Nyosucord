package app.nyosucord.manager.installer

import java.io.File

data class PatchRequest(
    val inputs: List<File>,
    val outputDir: File,
    val moduleApk: File
)

sealed interface PatchResult {
    data class Ok(val outputs: List<File>) : PatchResult
    data class Error(val message: String) : PatchResult
}

interface PatchEngine {
    val id: String
    fun patch(request: PatchRequest): PatchResult
}

class LspatchEngine(private val engineJar: File) : PatchEngine {
    override val id: String = "lspatch"

    override fun patch(request: PatchRequest): PatchResult {
        if (!engineJar.isFile) return PatchResult.Error("engine not bundled: ${engineJar.name}")
        if (request.inputs.isEmpty()) return PatchResult.Error("no input apks")
        if (!request.moduleApk.isFile) return PatchResult.Error("module apk missing")
        return PatchResult.Error("engine invocation not wired yet")
    }
}

class EngineRegistry(private val engines: List<PatchEngine>) {
    fun byId(id: String): PatchEngine? = engines.firstOrNull { it.id == id }
    fun ids(): List<String> = engines.map { it.id }
}
