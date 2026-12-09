package app.nyosucord.manager.installer

import java.io.File

class CollectSplitsStep : Step {
    override val name: String = "collect"

    override fun execute(context: PipelineContext) {
        val apks = context.sourceDir.listFiles { f -> f.extension == "apk" }?.sortedBy { it.name }
            ?: emptyList()
        check(apks.isNotEmpty()) { "no apks in ${context.sourceDir}" }
        check(apks.any { it.name == "base.apk" }) { "base.apk missing" }
        context.workDir.mkdirs()
        context.splits = apks.map { source ->
            val target = File(context.workDir, source.name)
            source.copyTo(target, overwrite = true)
            target
        }
    }
}

class PresignStep(private val signer: Signer) : Step {
    override val name: String = "presign"

    override fun execute(context: PipelineContext) {
        check(context.splits.isNotEmpty()) { "nothing to presign" }
        check(signer.isReady()) { "signer not ready" }
        for (apk in context.splits) {
            if (android.os.Build.VERSION.SDK_INT >= 30 && !ArscAlign.isAligned(apk)) {
                throw IllegalStateException("resources.arsc not 4096-aligned: ${apk.name}")
            }
        }
    }
}

class PatchStep(
    private val engine: PatchEngine,
    private val moduleApk: File
) : Step {
    override val name: String = "patch"

    override fun execute(context: PipelineContext) {
        val outputDir = File(context.workDir, "patched").apply { mkdirs() }
        val result = engine.patch(PatchRequest(context.splits, outputDir, moduleApk))
        when (result) {
            is PatchResult.Ok -> context.patched = result.outputs
            is PatchResult.Error -> throw IllegalStateException(result.message)
        }
    }
}

class VerifyStep : Step {
    override val name: String = "verify"

    override fun execute(context: PipelineContext) {
        check(context.patched.isNotEmpty()) { "no patched output" }
        for (apk in context.patched) {
            check(apk.isFile && apk.length() > 0) { "patched output invalid: ${apk.name}" }
        }
    }
}
