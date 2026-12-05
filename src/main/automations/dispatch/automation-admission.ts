// Ontology admission (`mithril-oac`) for automation runs, enforced as the host's settings say.
import { admissionEnforcement } from '../../../shared/orchestration/admission/admission-evidence'
import {
  createMithrilOacAdmissionRunner,
  type AdmissionRequest
} from '../../orchestration/admission/mithril-oac-admission'

let runner: ReturnType<typeof createMithrilOacAdmissionRunner> | null = null

export function runAutomationAdmission(request: AdmissionRequest) {
  runner ??= createMithrilOacAdmissionRunner()
  return runner(request, admissionEnforcement())
}
