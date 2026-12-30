/**
 * The factory's vocabulary, in one place. Every enum the schemas, guards and domain
 * module share lives here so there is exactly one spelling of each term.
 */

export const ROLES = ['ADMIN', 'FABRIC_TECH', 'GARMENT_TECH', 'PROJECT_MANAGER'] as const;
export type Role = (typeof ROLES)[number];

export const ROLE_LABELS: Readonly<Record<Role, string>> = {
  ADMIN: 'Admin',
  FABRIC_TECH: 'Fabric technician',
  GARMENT_TECH: 'Garment technician',
  PROJECT_MANAGER: 'Project manager'
};

export const PERMISSIONS = [
  'info',
  'fabrics',
  'operations',
  'master',
  'orders',
  'approve',
  'users'
] as const;
export type Permission = (typeof PERMISSIONS)[number];
export type PermissionMap = Record<Permission, boolean>;

/** Defaults from README.md §Roles and permissions. An admin may change any cell except ADMIN's. */
export const DEFAULT_PERMISSIONS: Readonly<Record<Role, PermissionMap>> = {
  ADMIN: { info: true, fabrics: true, operations: true, master: true, orders: true, approve: true, users: true },
  FABRIC_TECH: { info: false, fabrics: true, operations: false, master: false, orders: false, approve: false, users: false },
  GARMENT_TECH: { info: false, fabrics: false, operations: true, master: false, orders: false, approve: false, users: false },
  PROJECT_MANAGER: { info: false, fabrics: false, operations: false, master: false, orders: true, approve: true, users: false }
};

/**
 * CR-GOTC-02 R1 — deleting a garment, cone order, thread, machine type or fabric belongs to
 * this role alone. Deliberately **not** a cell in the permission matrix: the matrix is editable
 * on the Roles screen, and "admin only" would then be one checkbox away from not being true.
 */
export const DELETE_ROLE: Role = 'ADMIN';

export const ALL_PERMISSIONS_GRANTED: PermissionMap = {
  info: true,
  fabrics: true,
  operations: true,
  master: true,
  orders: true,
  approve: true,
  users: true
};

export const POSITIONS = ['NEEDLE', 'UPPER_LOOPER', 'LOWER_LOOPER', 'BOBBIN', 'SPREADER'] as const;
export type PositionName = (typeof POSITIONS)[number];

/**
 * Print/summary sort order: loopers first — that is how the factory's existing sheets read.
 * (CALCULATIONS.md §Thread summary strings, rule 1.)
 */
export const POSITION_SORT_ORDER: Readonly<Record<PositionName, number>> = {
  UPPER_LOOPER: 0,
  LOWER_LOOPER: 1,
  BOBBIN: 2,
  SPREADER: 3,
  NEEDLE: 4
};

export const POSITION_LABELS: Readonly<Record<PositionName, string>> = {
  NEEDLE: 'NEEDLE',
  UPPER_LOOPER: 'UPPER LOOPER',
  LOWER_LOOPER: 'LOWER LOOPER',
  BOBBIN: 'BOBBIN',
  SPREADER: 'SPREADER'
};

export const GARMENT_STATUSES = ['Draft', 'In development', 'Approved'] as const;
export type GarmentStatus = (typeof GARMENT_STATUSES)[number];

export const ORDER_STATUSES = [
  'Draft',
  'Pending approval',
  'Approved',
  'Ordered',
  'Completed',
  'Rejected'
] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

/**
 * CR-GOTC-02 R2 — the orders whose cones were actually bought, and so feed the thread stock
 * register. `Completed` is an `Ordered` order whose production has closed and whose left-over
 * cones have been counted.
 */
export const STOCK_STATUSES: readonly OrderStatus[] = ['Ordered', 'Completed'];

/**
 * CR-GOTC-05 — the thread stock screen's other tabs. `GET /thread-stock` is the register by
 * thread (one row per thread and colour); `GET /thread-stock/groups?by=` groups the very same
 * order lines by colour, by style or by order.
 */
export const THREAD_STOCK_GROUPINGS = ['colour', 'style', 'order'] as const;
export type ThreadStockGrouping = (typeof THREAD_STOCK_GROUPINGS)[number];

export const ROUNDING_MODES = ['PER_THREAD', 'PER_THREAD_PLUS_SAFETY', 'ORDER_TOTAL'] as const;
export type RoundingMode = (typeof ROUNDING_MODES)[number];

/**
 * Where the style is sewn, and so which machines stand threaded at once. The sample room runs
 * one machine of each type; the production line runs every operation on its own `machines`.
 * CR-GOTC-01 R5 showed both on the garment screen; CR-GOTC-04 makes the operation breakdown
 * and the cone order for one or the other.
 */
export const MACHINE_SETUP_MODES = ['SAMPLE_ROOM', 'PRODUCTION_LINE'] as const;
export type MachineSetupMode = (typeof MACHINE_SETUP_MODES)[number];

/** CR-GOTC-04 R3 — the style's free-text thread matching requirements. */
export const THREAD_MATCHING_MAX = 2000;

/** CR-GOTC-06 — an operation's body part, the PLM's section heading ("SLEEVE DART -SHORT SLEEVE"). */
export const BODY_PART_MAX = 60;
export const BODY_PART_MESSAGE = `Body part can be up to ${BODY_PART_MAX} characters.`;

/** Allowed status moves. Anything else is 409 INVALID_TRANSITION. */
export const ORDER_TRANSITIONS: Readonly<Record<OrderStatus, readonly OrderStatus[]>> = {
  Draft: ['Pending approval', 'Approved', 'Rejected'],
  'Pending approval': ['Approved', 'Rejected'],
  Approved: ['Ordered'],
  Ordered: ['Completed'],
  Completed: [],
  Rejected: []
};

/**
 * The same rule for a style. Approved is not a dead end — a style reopens into development
 * when the buyer changes their mind, and reopening clears its approval record.
 */
export const GARMENT_TRANSITIONS: Readonly<Record<GarmentStatus, readonly GarmentStatus[]>> = {
  Draft: ['In development', 'Approved'],
  'In development': ['Approved', 'Draft'],
  Approved: ['In development']
};

export const CONE_ORDER_COUNTER_ID = 'coneOrder';
export const CONE_ORDER_CODE_PREFIX = 'TCO-';

/** Ticket is inverse weight — a higher ticket is a finer thread. */
export const TICKET_MIN = 8;
export const TICKET_MAX = 400;

/**
 * CR-GOTC-03 R1 — Tex is **direct** weight: grams per 1,000 m of thread, so a higher Tex is a
 * heavier thread — the opposite way round from ticket. Commercial sewing threads are sold in
 * whole Tex sizes (18, 24, 27, 40 …).
 */
export const TEX_MIN = 1;
export const TEX_MAX = 1000;

/**
 * CR-GOTC-02 R3 — the factory's PLM operation-breakdown export, column by column, in the
 * order the PLM writes them. The header text is the PLM's own; the import matches it loosely
 * (case, spacing and punctuation ignored) and the export writes it back exactly.
 *
 * The last two are GOTC's additions: the PLM has no seam length and no colour, and the cone
 * calculation needs both. They are optional on import and always written on export, so a
 * sheet exported from GOTC re-imports with nothing lost.
 */
export const PLM_COLUMNS = [
  { key: 'sequence', header: 'Sequence Number' },
  { key: 'description', header: 'Operation Description' },
  { key: 'machineCode', header: 'Machine Code' },
  { key: 'machineConversion', header: 'Machine Conversion' },
  { key: 'stitchCount', header: 'Stitch Count' },
  { key: 'stitchCountUom', header: 'Stitch Count UOM' },
  { key: 'needleType', header: 'Needle Type' },
  { key: 'needleSize', header: 'Needle Size' },
  { key: 'needleThread', header: 'Needle Thread - Size/Type' },
  { key: 'bobbinThread', header: 'Bobbin Thread - Size/Type' },
  { key: 'spreaderThread', header: 'Spreader Thread - Size/Type' },
  { key: 'cutAllowance', header: 'Cut Allowance' },
  { key: 'seamFinishWidth', header: 'Seam Finish Width' },
  { key: 'seamAllowance', header: 'Seam Allowance' },
  { key: 'footSize', header: 'Foot Size' },
  { key: 'footPressure', header: 'Foot Pressure' },
  { key: 'trims', header: 'Trims' },
  { key: 'feedDogHeight', header: 'Feed Dog Height' },
  { key: 'threadTension', header: 'Thread Tension' },
  { key: 'bindingFolderType', header: 'Binding Folder Type' },
  { key: 'attachment', header: 'Attachment' },
  { key: 'comment', header: 'Comment' },
  { key: 'criticalOperation', header: 'Is Critical Operation' },
  { key: 'seamLengthCm', header: 'Seam Length (cm)' },
  { key: 'colourCode', header: 'Colour Code' }
] as const;
export type PlmColumnKey = (typeof PLM_COLUMNS)[number]['key'];

/**
 * The PLM spec fields an operation keeps as text, exactly as the PLM wrote them. GOTC does no
 * arithmetic on any of them — they travel with the operation so the floor can read them and
 * the PLM export can write them back.
 */
export const PLM_SPEC_FIELDS = [
  'machineCode',
  'machineConversion',
  'stitchCount',
  'stitchCountUom',
  'needleType',
  'needleSize',
  'needleThread',
  'bobbinThread',
  'spreaderThread',
  'cutAllowance',
  'seamFinishWidth',
  'seamAllowance',
  'footSize',
  'footPressure',
  'trims',
  'feedDogHeight',
  'threadTension',
  'bindingFolderType',
  'attachment'
] as const satisfies readonly PlmColumnKey[];
export type PlmSpecField = (typeof PLM_SPEC_FIELDS)[number];
