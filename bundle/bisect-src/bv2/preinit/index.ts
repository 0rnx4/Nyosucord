import { PatchSet } from "../lib/patcher";
import { installNoTrack } from "./notrack";
import type { Recovery } from "./recovery";

export interface PreinitResult {
  patches: PatchSet;
  recovery: Recovery;
}

export function preinit(recovery: Recovery): PreinitResult {
  const patches = new PatchSet();
  installNoTrack(patches);
  return { patches, recovery };
}
