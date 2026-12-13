import { PatchSet } from "../lib/patcher";
import { installNoTrack } from "./notrack";

export interface PreinitResult {
  patches: PatchSet;
}

export function preinit(): PreinitResult {
  const patches = new PatchSet();
  installNoTrack(patches);
  return { patches };
}
