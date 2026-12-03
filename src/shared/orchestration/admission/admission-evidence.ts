/** `off` skips the check (tests and hosts without the ontology); it never blocks or warns. */
export type AdmissionEnforcement = 'enforce' | 'warn' | 'off'

export type AdmissionEvidence = {
  /** Exit code observed from mithril-oac act admit-precheck: 0 admit, 2 defer, 3 refuse. */
  exitCode: number | null
  /** True only for exit 0. A missing executable, timeout, or malformed output never admits. */
  admitted: boolean
  /** Warn records the verdict without blocking; enforce blocks every failed check. */
  enforcement: AdmissionEnforcement
  decision: 'admit' | 'defer' | 'refuse' | 'unavailable'
  rule: string | null
  stdoutTail: string
  stderrTail: string
  startedAt: number
  completedAt: number
  error: string | null
}

export function admissionEnforcement(
  value = process.env.MITHRIL_OAC_ENFORCE
): AdmissionEnforcement {
  const mode = value?.trim().toLowerCase()
  return mode === 'warn' || mode === 'off' ? mode : 'enforce'
}
