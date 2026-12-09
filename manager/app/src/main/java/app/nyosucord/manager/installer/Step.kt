package app.nyosucord.manager.installer

import java.io.File

class PipelineContext(
    val workDir: File,
    val sourceDir: File,
    var splits: List<File> = emptyList(),
    var patched: List<File> = emptyList()
)

interface Step {
    val name: String
    fun execute(context: PipelineContext)
}

sealed interface StepOutcome {
    data class Done(val step: String) : StepOutcome
    data class Failed(val step: String, val cause: Throwable) : StepOutcome
}

class StepRunner(private val steps: List<Step>) {
    fun run(context: PipelineContext, onProgress: (StepOutcome) -> Unit): Boolean {
        for (step in steps) {
            try {
                step.execute(context)
                onProgress(StepOutcome.Done(step.name))
            } catch (t: Throwable) {
                onProgress(StepOutcome.Failed(step.name, t))
                return false
            }
        }
        return true
    }
}
