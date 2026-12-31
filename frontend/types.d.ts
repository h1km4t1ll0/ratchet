// Wire types for the Hex API. The browser never supplies a proof to the engine.
export type Role = 'admin' | 'operator' | 'viewer'
export interface User {
  username: string
  role: Role
  tenant: string
  authenticated: true
  radarEnabled?: boolean
  radarInstant?: boolean
  inboxAvailable?: boolean
  agendaAvailable?: boolean
}
export interface AgendaEntry {
  id: string
  kind: 'mail' | 'calendar' | 'prepare' | 'remind'
  status: 'queued' | 'ready' | 'done' | 'failed' | 'paused'
  priority?: 'high' | 'normal'
  goal?: string
  steps?: { title: string; result?: string }[]
  title: string
  detail: string
  due: number
  created: number
  sources: { chat: string; text: string }[]
}
export interface SyncSource {
  health?: { status: 'ok' | 'retry' | 'blocked'; seen: number; next: number } | null
  label?: string
  id: string
  hint: string
  service: 'calendar' | 'drive' | 'github'
  checked: number | null
  count: number
  enabled: boolean
}
export interface Agenda {
  connections?: SyncSource[]
  topicsRevision?: string
  paired?: boolean
  memory?: boolean
  revision: string
  semantic: boolean
  mail: boolean
  zone: string
  calendar: number
  linked: number
  entries: AgendaEntry[]
}
export interface InboxMessage extends RadarLink {
  matchedQuery?: string
  learned?: boolean
  context?: string[]
  id: string
  item: string
  created: number
  topic: string
  query: string
  source: string
  chat: string
  firstSource?: string
  firstChat?: string
  reason: string
  alternatives: RadarLink[]
  bundle: boolean
  seen: boolean
  opened: boolean
  vote: -1 | 0 | 1
  ignored: boolean
  replies: { input: string; answer: string; created: number }[]
}
export interface Inbox {
  messages: InboxMessage[]
  passive: boolean
  revision: string
}
export interface MailResult {
  available: boolean
  revision: string
  linked: boolean
  provider?: string
  address?: string
  checked?: number
  messages: Array<{id: string, title: string, sender: string, date: string}>
}
export interface RadarLink {
  publishedAt?: number
  title: string
  url: string
  site: string
  excerpt: string
}
export interface RadarRanking {
  semantic: number
  pairwise: number
  context: number
  explore: number
  pairs: number
  votes: number
}
export interface SearchDecision {
  ranking?: RadarRanking
  at: number
  route: 'web' | 'cars' | 'reference' | 'feed' | 'mixed'
  candidates: number
  hidden?: number
  matches: number
  query: string
  matchedQuery?: string
  title?: string
  reason?: string
  site?: string
}
export interface RadarPreference {
  mode: 'hide' | 'lower' | 'boost'
  term: string
}
export interface RadarItem {
  preference?: RadarPreference
  intentPaused?: boolean
  intentReason?: 'postponed' | 'cancelled' | 'purchased' | 'budget' | 'changed'
  intentAt?: number
  intentChat?: string
  intentSource?: string
  activity?: SearchDecision[]
  publishedAt?: number
  matchedQuery?: string
  learned?: boolean
  id: string
  topic: string
  query: string
  source: string
  chat: string
  created: number
  firstSource?: string
  firstChat?: string
  firstCreated?: number
  status: 'noticed' | 'watching' | 'found'
  web?: boolean
  scout?: boolean
  nextRun?: number
  bundle?: boolean
  alternatives?: RadarLink[]
  site?: string
  excerpt?: string
  rated?: number
  lastVote?: -1 | 0 | 1
  title: string
  url: string
  reason: string
  seen: boolean
  checked: number
}
export interface RadarSuggestion {
  event: string
  chat: string
  topic: string
  query: string
  source: string
}
export interface RadarHistory {
  items: RadarSuggestion[]
  cursor: string
}
export interface Radar {
  rankRatings?: boolean
  instant?: boolean
  enabled: boolean
  webAvailable?: boolean
  historyAvailable?: boolean
  scout?: boolean
  hour?: number
  zone?: string
  nextRun?: number
  revision: string
  items: RadarItem[]
}
export interface Member { username: string; role: Role; sessions: number }
export interface Members {
  members: Member[]
  audit?: { actor: string; target: string; action: string; at: string }[] | null
}
export interface PersonalSuggestions {
  profile: {
    enabled: boolean
    revision: string
    counts: [number, number][]
  }
  order: number[]
}
export interface Stats {
  days: { day: string; runs: number }[]
  runs: number
  replies: number
  tools: number
  errors: number
  top: { tool: string; n: number }[] | null
  usage: { count: number; latency: number | null; tokens: number | null; failed: number }
}
export interface Config {
  provider: string
  model: string
  key: boolean
  efforts?: string[]
  toolProtocol?: 'auto' | 'native' | 'json'
  steps: string
  tools: string
  canPropose: boolean
}
// Older rows predate the durable scheduler ledger.
export interface RunReceipt {
  runId?: string
  scheduledFor?: number
  status?: 'unknown' | 'success' | 'failed'
  executable?: string
  recovered?: boolean
}
export interface RunReport extends RunReceipt {
  id: string
  ok: boolean
  time: number
  title: string
  result: string
}
export interface Message extends RunReceipt {
  local?: boolean
  role: string
  content: string
  time: number
  decision?: string
  job?: string
  taskRun?: string
  taskReport?: string
  attempt?: string
  base?: number
  phase?: number
  phases?: number
}
export interface Review {
  checked?: string
  sample?: string
  proof?: string
  outputCheck?: 'input' | 'report'
}
export interface Plan extends Review {
  title: string
  script: string
  cron: string
  prompt?: string
  offset?: string
  id?: string
  token?: string
}
export type ReportSource = 'input' | 'question' | 'file' | 'skill'
export interface SkillReport {
  tool: string
  proof: string
  version: string
  instruction: string
  file: boolean
}
export interface ReportPreview {
  token: string
  proof: string
  tool: string
  result: string
  minutes: string
  sourceKind: ReportSource
}
export interface Job extends Plan {
  localTool?: string
  sourceKind?: ReportSource
  revoked?: boolean
  executable?: string
  id: string
  offset: string
  next: number
  minutes?: number
  paused: boolean
}
export interface PackingInputs { capacity: number; items: number }
export interface ToolPlan extends Review {
  packing?: PackingInputs
  kind: 'tool'
  local?: boolean
  measurement?: 'bytes' | 'scalars' | 'words' | 'lines' | 'blank' | 'nonblank'
  textRule?: 'upper' | 'trim' | 'spaces'
  recovery?: { prior: string; cases: number; before: number; after: number }
  recoveryEvidence?: {
    suite: 'transform-v1'
    prior: string
    proof: string
    operation: string
    before: string
    after: string
  }
  title: string
  token: string
  script: string
  example: string
}
export interface Patch { module: string; id: string; status: 'ready' | 'present' | 'stale' }
export interface Change { id: string; module: string; task?: string; old: string; input: string; test: string }
export interface UsageRow {
  callsUsed: number
  meteredCalls: number
  reportedTokens: number
}
export interface BackgroundTask {
  id: string
  runId: string
  prompt: string
  phases: number
  completed: number
  outline?: string[]
  dependencies?: number[][]
  parallelism?: number
  autoResume?: 1
  retryProvider?: 1
  providerRetries?: number
  providerRetryAt?: number
  waitingForProvider?: 1
  intervalMinutes?: number
  nextPhaseAt?: number
  waitingForPhase?: 1
  waitingForWorkspace?: 1
  waitingForCodex?: 1
  partner?: number
  staged?: number
  reviewState?: 'requested' | 'checking' | 'repairing' | 'approved' | 'rejected'
  repairs?: 0 | 1
  reviewNote?: string
  reviewKey?: string
  inspect?: 1
  reviewPath?: string
  reviewPage?: string
  callLimit?: number
  callsUsed?: number
  workerCalls?: number[]
  phaseUsage?: UsageRow[]
  meteredCalls?: number
  reportedTokens?: number
  status: 'running' | 'stopping' | 'stopped' | 'failed' | 'interrupted' | 'completed'
  updated: number
  error: string
}
export interface State {
  config: Config
  sessions: { id: string; title: string }[]
  busy: boolean
  task?: BackgroundTask | null
  project: string
  database: string
  plugin: boolean
  mcpServers?: string[]
  files?: string[]
  skills: string[]
  custom?: string[]
  memory: string
  memoryRevision: string
  policy: string
  previous: boolean
  history: RunReport[]
  pendingRuns?: string[]
  runGuards?: Record<string, string>
  jobs: Job[]
  extensions?: boolean
  patches?: Patch[]
}
export interface Intent {
  label: string
  placeholder?: string
  device?: string
  intent?: string
  revision?: string
}
export interface Approval {
  selection?: { table: string; rule: string; column: string; filter: string }
  id: string
  tool: string
  input?: string
  path?: string
  old?: string
  section?: string
  key?: string
}
export interface Feedback { previous?: string; question?: string }
export interface Proposal { base: string; answer: string; question: string; rule: string }
export interface Version { id: string; time: number; text: string }
export interface EventProfile {
  unitMinutes: 1 | 60 | 1440 | 10080
  receipt: string
  proof: string
}
export interface Inspection { proof: string; output: string; localKind?: 'decimal' | 'text' }
export interface Mission {
  run: string
  base: string
  files: string[]
  goal: string
  stage: 'starting' | 'mission' | 'applying' | 'verifying' | 'stopping' | 'stopped' | 'ready'
  reason?: 'cancelled' | 'setup' | 'proof' | 'tests' | 'review' | 'interrupted'
  log?: string
  canRecheck?: boolean
  verificationInterrupted?: true
  proofMemory?: true
  elapsedSeconds?: number
  workerDelayed?: true
  patchStats?: [number, number][]
  focused?: true
  recheck?: boolean
  restored?: true
  restoredFrom?: string
  task?: Pick<BackgroundTask, 'completed' | 'reviewState' | 'partner' | 'callsUsed' | 'callLimit' |
    'meteredCalls' | 'reportedTokens' | 'workerCalls' | 'staged' | 'phaseUsage' | 'dependencies'> &
    { phases?: number; workerUsage?: UsageRow[] }
  checkStage?: 'prepare' | 'setup' | 'interface' | 'proof' | 'tests'
  proofStep?: 'gate' | 'theorem' | 'verdict'
  revision?: string
  branch?: string
  diff?: string
  pr?: string
}
export interface DevelopmentInfo {
  base: string
  token: string
  files: string[]
  focusBytes?: Record<string, number>
  busy: boolean
  lowMemory?: boolean
  current: Mission | null
}
export interface Results {
  me: User | { authenticated: false; setup: boolean }
  members: Members
  personal: PersonalSuggestions
  radar: Radar
  mail: MailResult
  inbox: Inbox
  agenda: Agenda
  radarHistory: RadarHistory
  radarFollow: Radar
  stats: Stats
  state: State
  messages: Message[]
  chat: string
  taskStart: BackgroundTask | null
  taskStop: BackgroundTask | null
  taskResume: BackgroundTask | null
  taskStatus: BackgroundTask | null
  developInfo: DevelopmentInfo
  developStart: Mission
  developRecheck: Mission
  developStatus: Mission
  developStop: Mission
  localTask: boolean
  patches: Patch[]
  patch: Change
  memoryHistory: Version[]
  request: { id: string; messages: unknown[] } | null
  approval: Approval | null
  models: string[]
  probe: number
  skill: string
  skillReports: string
  generate: Change | string
  recall: string
  devices: Intent[]
  mcpCatalog: string
  plan: Plan
  cronPreview: number[]
  runJob: { id: string; ok: boolean } | true
  previewScript: Inspection
  compareRepair: 'body' | 'blocked' | 'unchanged' | 'unconstrained'
  verifyScript: Inspection
  tryTool: string
  toolSource: string | { script: string; receipt: string; calendar?: EventProfile }
  previewEventMinutes: Inspection & { operand: string }
  reviewRunRemoval: Results['reviewToolRemoval']
  reviewToolRemoval: { id: string; generation: string; reports: string }
  verifyTool: Inspection
  previewTool: Inspection
  inspectReportSkill: SkillReport | null
  previewLocalReport: ReportPreview
  previewRunReport: ReportPreview
  previewInspectorReport: ReportPreview
  enableLocalReport: string
  suggestRule: Proposal
}
export type Result<K extends string> = K extends keyof Results ? Results[K] : unknown
export type Api = <K extends string>(op: K, args?: Record<string, unknown>, question?: Message) => Promise<Result<K>>
export type Dialog = (title: string, content: string) => void
export type Notice = (text: string) => void
export type Actions = Record<string, (key: string, button: HTMLButtonElement) => unknown>
export interface Context {
  api: Api
  notice: Notice
  dialog: Dialog
  modal: HTMLDialogElement
}
