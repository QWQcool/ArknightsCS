/* ArknightsCS Web GM — Extensions 2 / 3 / 4 / 5 Typed API Wrappers (100% Offline) */

import { api, qp } from "./client";

const ADMIN_BASE = "/api/admin";

/* ==========================================================================
   Ext 2: Visual Branching SL Timeline Tree
   ========================================================================== */

export interface SnapshotTreeNode {
  id: string;
  parent_id?: string | null;
  children?: string[];
  depth: number;
  branch_index: number;
  branch_label?: string;
  name: string;
  auto?: boolean;
  reason?: string;
  is_head?: boolean;
  theme?: string;
  mode?: string;
  mode_grade?: number;
  zone?: number;
  pos_x?: number;
  pos_y?: number;
  pos?: { x?: number; y?: number } | [number, number] | null;
  stage?: string;
  stage_id?: string;
  seed?: string | number;
  gold?: number;
  hope?: number;
  hp_current?: number;
  hp_max?: number;
  shield?: number;
  relic_count?: number;
  char_count?: number;
  created_at?: number;
  [key: string]: unknown;
}

export interface SnapshotTreeResp {
  ok: boolean;
  player_id: string;
  head_id?: string | null;
  total: number;
  roots: string[];
  nodes: SnapshotTreeNode[];
}

export interface SnapshotBranchReq {
  player_id?: string;
  name?: string;
  branch_label?: string;
}

export interface SnapshotBranchResp {
  ok: boolean;
  snapshot?: SnapshotTreeNode;
  node?: SnapshotTreeNode;
  [key: string]: unknown;
}

export async function getSnapshotTree(playerId?: string): Promise<SnapshotTreeResp> {
  const query = qp({ player_id: playerId });
  const raw = await api<Partial<SnapshotTreeResp>>(`${ADMIN_BASE}/rlv2/snapshots/tree${query}`);
  const nodes = Array.isArray(raw.nodes) ? raw.nodes : [];
  return {
    ok: raw.ok !== false,
    player_id: String(raw.player_id || playerId || ""),
    head_id: raw.head_id ?? null,
    total: typeof raw.total === "number" ? raw.total : nodes.length,
    roots: Array.isArray(raw.roots) ? raw.roots : [],
    nodes,
  };
}

export async function branchSnapshot(
  snapId: string,
  req: SnapshotBranchReq,
): Promise<SnapshotBranchResp> {
  return api<SnapshotBranchResp>(
    `${ADMIN_BASE}/rlv2/snapshots/${encodeURIComponent(snapId)}/branch`,
    {
      method: "POST",
      body: {
        player_id: req.player_id,
        name: req.name,
        branch_label: req.branch_label,
      },
    },
  );
}

/* ==========================================================================
   Ext 4a & 4b: Local Portrait Calibration Transforms & Portrait Index
   ========================================================================== */

export interface PortraitTransform {
  offset_x: number;
  offset_y: number;
  scale: number;
  flip_x?: boolean;
  updated_at?: number;
}

export interface PortraitTransformsResp {
  ok: boolean;
  transforms: Record<string, PortraitTransform>;
}

export interface SavePortraitTransformReq {
  key: string;
  offset_x: number;
  offset_y: number;
  scale: number;
  flip_x?: boolean;
  reset?: boolean;
}

export interface PortraitCharEntry {
  url?: string;
  filename: string;
  source?: string;
  transform?: PortraitTransform;
}

export interface PortraitIndexResp {
  ok: boolean;
  files: Array<
    | string
    | {
        filename?: string;
        name?: string;
        url?: string;
        width?: number;
        height?: number;
        size_bytes?: number;
      }
  >;
  transforms: Record<string, PortraitTransform>;
  char_map: Record<string, PortraitCharEntry>;
}

export function resolvePortraitUrl(
  entry?: { url?: string; filename?: string } | null,
  version?: number,
): string {
  if (!entry) return "";
  let base = "";
  if (entry.url && typeof entry.url === "string") {
    base = entry.url;
  } else if (entry.filename) {
    base = `${ADMIN_BASE}/illusts/file/${encodeURIComponent(entry.filename)}`;
  }
  if (!base) return "";
  if (version !== undefined) {
    return `${base}${base.includes("?") ? "&" : "?"}v=${version}`;
  }
  return base;
}

export async function getPortraitTransforms(): Promise<PortraitTransformsResp> {
  const raw = await api<Partial<PortraitTransformsResp>>(`${ADMIN_BASE}/illusts/transforms`);
  return {
    ok: raw.ok !== false,
    transforms: raw.transforms && typeof raw.transforms === "object" ? raw.transforms : {},
  };
}

export async function savePortraitTransform(
  req: SavePortraitTransformReq,
): Promise<PortraitTransformsResp> {
  const raw = await api<Partial<PortraitTransformsResp>>(`${ADMIN_BASE}/illusts/transforms`, {
    method: "POST",
    body: req,
  });
  return {
    ok: raw.ok !== false,
    transforms: raw.transforms && typeof raw.transforms === "object" ? raw.transforms : {},
  };
}

export async function getPortraitIndex(): Promise<PortraitIndexResp> {
  const raw = await api<Partial<PortraitIndexResp>>(`${ADMIN_BASE}/illusts/portrait-index`);
  return {
    ok: raw.ok !== false,
    files: Array.isArray(raw.files) ? raw.files : [],
    transforms: raw.transforms && typeof raw.transforms === "object" ? raw.transforms : {},
    char_map: raw.char_map && typeof raw.char_map === "object" ? raw.char_map : {},
  };
}

/* ==========================================================================
   Ext 4c: Custom Operator Skill / Stat Combo Validator
   ========================================================================== */

export interface CharSkillPreview {
  skill_id: string;
  name?: string;
  owner_char_id?: string;
  owner_name?: string;
  sp_cost?: number;
  effective_sp_cost?: number;
  init_sp?: number;
  effective_init_sp?: number;
  duration?: number;
  valid?: boolean;
  sp_type?: string | number;
  [key: string]: unknown;
}

export interface ValidateCharComboReq {
  base_char_id: string;
  name?: string;
  skills?: string[];
  stats?: Record<string, unknown>;
  talents?: unknown[];
}

export interface ValidateCharComboResp {
  ok: boolean;
  valid: boolean;
  power_score: number;
  tier_label: string;
  effective_stats: Record<string, number | string | null | undefined>;
  skill_previews: CharSkillPreview[];
  warnings: string[];
  errors: string[];
  [key: string]: unknown;
}

export async function validateCharCombo(
  req: ValidateCharComboReq,
): Promise<ValidateCharComboResp> {
  const raw = await api<Partial<ValidateCharComboResp>>(
    `${ADMIN_BASE}/studio/chars/validate-combo`,
    {
      method: "POST",
      body: {
        base_char_id: req.base_char_id,
        name: req.name,
        custom_name: req.name,
        skills: req.skills ?? [],
        grafted_skills: req.skills ?? [],
        stats: req.stats ?? {},
        talents: req.talents,
      },
    },
  );
  return {
    ok: raw.ok !== false,
    valid: Boolean(raw.valid),
    power_score: Number(raw.power_score ?? 0),
    tier_label: String(raw.tier_label || "标准均衡"),
    effective_stats:
      raw.effective_stats && typeof raw.effective_stats === "object" ? raw.effective_stats : {},
    skill_previews: Array.isArray(raw.skill_previews) ? raw.skill_previews : [],
    warnings: Array.isArray(raw.warnings) ? raw.warnings.map(String) : [],
    errors: Array.isArray(raw.errors) ? raw.errors.map(String) : [],
  };
}

/* ==========================================================================
   Ext 5: Unified Campaign Mod Pack (S2 x S3 x S5)
   ========================================================================== */

export interface CampaignInspectResp {
  ok: boolean;
  pack_id: string;
  pack_name: string;
  theme: string;
  zone_count: number;
  node_count: number;
  story_ids: string[];
  missing_story_ids: string[];
  level_ids: string[];
  missing_level_ids: string[];
  custom_reward_nodes: number;
  boss_clear_nodes: number;
  ready: boolean;
  warnings?: string[];
  [key: string]: unknown;
}

export interface CampaignExportReq {
  pack_id: string;
  name?: string;
  description?: string;
  include_tech?: boolean;
  include_rules?: boolean;
}

export interface CampaignExportResp {
  ok: boolean;
  bundle: Record<string, unknown>;
  filename?: string;
  sha256?: string;
  inspect?: CampaignInspectResp;
  counts?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface CampaignActivateReq {
  bundle: Record<string, unknown>;
  player_id?: string;
  apply_live?: boolean;
}

export interface CampaignActivateResp {
  ok: boolean;
  entry_pack_id?: string;
  pack_id?: string;
  pack_name?: string;
  story_activated?: string | null;
  levels_bound?: string[] | number;
  bound_carriers?: Array<{ stage_id: string; level_id: string; level_key?: string }>;
  applied_live?: boolean;
  live_applied?: boolean;
  live_zone_count?: number;
  live_node_count?: number;
  imported?: Record<string, unknown>;
  warnings?: string[];
  errors?: string[];
  message?: string;
  [key: string]: unknown;
}

export async function inspectCampaign(packId: string): Promise<CampaignInspectResp> {
  const raw = await api<Partial<CampaignInspectResp>>(`${ADMIN_BASE}/studio/campaign/inspect`, {
    method: "POST",
    body: { pack_id: packId },
  });
  return {
    ok: raw.ok !== false,
    pack_id: String(raw.pack_id || packId),
    pack_name: String(raw.pack_name || packId),
    theme: String(raw.theme || ""),
    zone_count: Number(raw.zone_count ?? 0),
    node_count: Number(raw.node_count ?? 0),
    story_ids: Array.isArray(raw.story_ids) ? raw.story_ids.map(String) : [],
    missing_story_ids: Array.isArray(raw.missing_story_ids)
      ? raw.missing_story_ids.map(String)
      : [],
    level_ids: Array.isArray(raw.level_ids) ? raw.level_ids.map(String) : [],
    missing_level_ids: Array.isArray(raw.missing_level_ids)
      ? raw.missing_level_ids.map(String)
      : [],
    custom_reward_nodes: Number(raw.custom_reward_nodes ?? 0),
    boss_clear_nodes: Number(raw.boss_clear_nodes ?? 0),
    ready: Boolean(raw.ready),
    warnings: Array.isArray(raw.warnings) ? raw.warnings.map(String) : [],
  };
}

export async function exportCampaign(req: CampaignExportReq): Promise<CampaignExportResp> {
  const raw = await api<Record<string, unknown>>(`${ADMIN_BASE}/studio/campaign/export`, {
    method: "POST",
    body: req,
  });
  const bundle =
    raw && typeof raw.bundle === "object" && raw.bundle !== null
      ? (raw.bundle as Record<string, unknown>)
      : raw;
  return {
    ...(raw as Record<string, unknown>),
    ok: raw?.ok !== false,
    bundle,
    sha256: typeof bundle?.sha256 === "string" ? bundle.sha256 : undefined,
  };
}

export async function activateCampaign(req: CampaignActivateReq): Promise<CampaignActivateResp> {
  return api<CampaignActivateResp>(`${ADMIN_BASE}/studio/campaign/activate`, {
    method: "POST",
    body: {
      bundle: req.bundle,
      player_id: req.player_id,
      apply_live: req.apply_live,
    },
  });
}

/* ==========================================================================
   Ext 3 (Link): Director Run Archives & Report Cards
   ========================================================================== */

export interface DirectorArchiveSummary {
  archive_id: string;
  id?: string;
  title?: string;
  note?: string;
  theme?: string;
  theme_name?: string;
  mode?: string;
  mode_grade?: number;
  seed?: string | number;
  outcome?: string;
  ending?: string;
  ending_id?: string;
  ending_name?: string;
  ending_label?: string;
  victory?: boolean;
  zone_reached?: number;
  zones_count?: number;
  nodes_count?: number;
  spliced_count?: number;
  max_zone?: number;
  battles_cleared?: number;
  battles_count?: number;
  total_damage?: number;
  relic_count?: number;
  squad_count?: number;
  troop_count?: number;
  created_at?: number;
  updated_at?: number;
  pack_id?: string;
  [key: string]: unknown;
}

export interface RunReportCardOp {
  char_id: string;
  char_name?: string;
  name?: string;
  profession?: string;
  total_damage?: number;
  total_dmg?: number;
  damage?: number;
  dps?: number;
  avg_dps?: number;
  battles?: number;
  heal?: number;
  taken?: number;
  kills?: number;
  level?: number;
  evolve_phase?: number;
  [key: string]: unknown;
}

export interface RunReportCardZoneBattle {
  id?: string;
  stage_id?: string;
  stage_code?: string;
  stage_name?: string;
  total_damage?: number;
  duration_sec?: number;
  victory?: boolean;
  created_at?: number;
}

export interface RunReportCardZoneMvp {
  zone: number;
  zone_name?: string;
  char_id?: string;
  name?: string;
  damage?: number;
  dps?: number;
  stage?: string;
  [key: string]: unknown;
}

export interface RunReportCardRelic {
  id?: string;
  relic_id?: string;
  name?: string;
  description?: string;
  rarity?: string;
}

export interface RunReportCardSquadMember {
  char_id?: string;
  charId?: string;
  name?: string;
  profession?: string;
  level?: number;
  evolve_phase?: number;
  evolvePhase?: number;
  stars?: number;
  skin?: string;
}

export interface RunReportCardDpsSummary {
  battles_count?: number;
  battle_count?: number;
  total_damage?: number;
  total_duration_sec?: number;
  total_dps?: number;
  mvp_char?: RunReportCardOp | null;
  operators?: RunReportCardOp[];
  zone_battles?: RunReportCardZoneBattle[];
}

export interface RunReportCard {
  archive_id?: string;
  id?: string;
  title?: string;
  note?: string;
  theme?: string;
  theme_name?: string;
  seed?: string | number;
  outcome?: string;
  ending?: string;
  ending_id?: string;
  ending_name?: string;
  ending_label?: string;
  victory?: boolean;
  mode?: string;
  mode_grade?: number;
  zone_reached?: number;
  zones_count?: number;
  nodes_count?: number;
  spliced_count?: number;
  max_zone?: number;
  battles_cleared?: number;
  duration_sec?: number;
  total_damage?: number;
  avg_dps?: number;
  gold?: number;
  hope?: number;
  hp_current?: number;
  hp_max?: number;
  property?: Record<string, unknown>;
  created_at?: number;
  pack_id?: string;
  mvp?: RunReportCardOp | null;
  zone_mvps?: RunReportCardZoneMvp[];
  operators?: RunReportCardOp[];
  dps_breakdown?: RunReportCardOp[];
  dps_summary?: RunReportCardDpsSummary | null;
  core_relics?: Array<string | RunReportCardRelic>;
  relics?: Array<string | RunReportCardRelic>;
  troop?: Array<string | RunReportCardSquadMember>;
  squad?: Array<string | RunReportCardSquadMember>;
  squad_roster?: Array<string | RunReportCardSquadMember>;
  [key: string]: unknown;
}

export async function listDirectorArchives(): Promise<DirectorArchiveSummary[]> {
  const data = await api<any>(`${ADMIN_BASE}/studio/director/archives`);
  const list: any[] = Array.isArray(data)
    ? data
    : Array.isArray(data?.archives)
      ? data.archives
      : Array.isArray(data?.items)
        ? data.items
        : [];
  return list
    .map((item) => ({
      ...item,
      archive_id: String(item?.archive_id || item?.id || ""),
    }))
    .filter((item) => Boolean(item.archive_id));
}

export async function getDirectorReportCard(archiveId: string): Promise<RunReportCard> {
  const data = await api<any>(
    `${ADMIN_BASE}/studio/director/archives/${encodeURIComponent(archiveId)}/report-card`,
  );
  const card = (data && (data.report_card || data.card || data.report)) || data || {};
  return {
    ...card,
    archive_id: String(card.archive_id || card.id || archiveId),
  };
}

/* ==========================================================================
   Module 2B: Enriched Battle Timeline, Skill Axis & Stage Squad Leaderboard
   ========================================================================== */

export interface BattleTimelinePoint {
  t: number;
  dps: number;
  dps5: number;
  hps5: number;
  dtps5: number;
  enemies: number;
  active_skills: number | string[];
}

export interface BattleSkillWindow {
  char_id: string;
  source_id: string;
  name: string;
  is_token: boolean;
  start_sec: number;
  end_sec: number;
  dmg: number;
  active: boolean;
}

export interface BattleDamageBreakdown {
  phys_dmg: number;
  arts_dmg: number;
  true_dmg: number;
  elem_dmg: number;
}

export interface StageLeaderboardStageOption {
  stage_id: string;
  stage_code: string;
  stage_name: string;
  run_count: number;
  best_dps: number;
  fastest_sec: number;
}

export interface StageLeaderboardSquadOp {
  char_id: string;
  name: string;
  profession: string;
}

export interface StageLeaderboardEntry {
  rank: number;
  id: string;
  created_at: number;
  stage_id: string;
  stage_code: string;
  stage_name: string;
  victory: boolean;
  duration_sec: number;
  total_damage: number;
  total_dps: number;
  peak_dps: number;
  mvp_name: string;
  mvp_char_id?: string;
  squad: StageLeaderboardSquadOp[];
  has_timeline?: boolean;
}

export interface StageLeaderboardResp {
  ok: boolean;
  stage_id: string;
  victory_only: boolean;
  stages: StageLeaderboardStageOption[];
  entries: StageLeaderboardEntry[];
}

export async function getStageLeaderboard(opts?: {
  stage_id?: string;
  victory_only?: boolean;
  limit?: number;
}): Promise<StageLeaderboardResp> {
  const query = qp({
    stage_id: opts?.stage_id || undefined,
    victory_only: opts?.victory_only ? "true" : undefined,
    limit: opts?.limit ?? 30,
  });
  const raw = await api<any>(`${ADMIN_BASE}/reports/leaderboard${query}`);
  const stagesRaw: any[] = Array.isArray(raw?.stages) ? raw.stages : [];
  const entriesRaw: any[] = Array.isArray(raw?.entries) ? raw.entries : [];
  return {
    ok: raw?.ok !== false,
    stage_id: String(raw?.stage_id || opts?.stage_id || ""),
    victory_only: Boolean(raw?.victory_only ?? opts?.victory_only),
    stages: stagesRaw.map((s) => ({
      stage_id: String(s?.stage_id || ""),
      stage_code: String(s?.stage_code || s?.stage_id || ""),
      stage_name: String(s?.stage_name || s?.stage_id || ""),
      run_count: Number(s?.run_count ?? 0),
      best_dps: Number(s?.best_dps ?? 0),
      fastest_sec: Number(s?.fastest_sec ?? 0),
    })),
    entries: entriesRaw.map((e, idx) => ({
      rank: Number(e?.rank ?? idx + 1),
      id: String(e?.id || ""),
      created_at: Number(e?.created_at ?? 0),
      stage_id: String(e?.stage_id || ""),
      stage_code: String(e?.stage_code || e?.stage_id || ""),
      stage_name: String(e?.stage_name || e?.stage_id || ""),
      victory: e?.victory !== false,
      duration_sec: Number(e?.duration_sec ?? 0),
      total_damage: Number(e?.total_damage ?? 0),
      total_dps: Number(e?.total_dps ?? 0),
      peak_dps: Number(e?.peak_dps ?? e?.total_dps ?? 0),
      mvp_name: String(e?.mvp_name || ""),
      mvp_char_id: e?.mvp_char_id ? String(e.mvp_char_id) : "",
      squad: Array.isArray(e?.squad)
        ? e.squad.map((op: any) => ({
            char_id: String(op?.char_id || ""),
            name: String(op?.name || op?.char_id || ""),
            profession: String(op?.profession || "UNKNOWN"),
          }))
        : [],
      has_timeline: Boolean(e?.has_timeline),
    })),
  };
}
