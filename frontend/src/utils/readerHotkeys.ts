/** 阅读页自定义快捷键。
 *
 *  模型: 每个「按键」可绑定**多个**动作(与设置界面里的矩阵一致), 实际触发时
 *  只执行**当前阅读模式下第一个适用**的动作 —— 因此同一个键可以在「左右分页」
 *  和「上下滚动」下表现不同(例如下键: 分页模式翻页, 滚动模式下半页)。
 *
 *  纯数据与纯函数, 不碰 DOM, 便于单测。 */

/** 阅读模式大类: 分页(左右翻页) 与 滚动(上下滑动/连续阅读/隐藏已读)。 */
export type ReadingModeKind = 'paged' | 'scroll'

export type HotkeyActionId =
  | 'prevPage'
  | 'nextPage'
  | 'prevChapter'
  | 'nextChapter'
  | 'chapterStart'
  | 'chapterEnd'
  | 'catalog'
  | 'settings'
  | 'search'
  | 'speech'
  | 'autoScroll'
  | 'fullscreen'
  | 'nightMode'
  | 'back'
  | 'none'

export interface HotkeyAction {
  id: HotkeyActionId
  label: string
  /** 适用模式; both 表示两种模式都适用。 */
  scope: 'both' | ReadingModeKind
  hint?: string
}

/** 动作表(即设置界面里的一行)。
 *
 *  翻页只有「上一页 / 下一页」两个动作, 不分半页: 滚动模式下的整页滚动就是
 *  翻一页, 两个动作各自按当前模式分流(见 ReaderView 的 pageForward)。之前把
 *  半页拆成独立动作, 会让同一按键在同模式下挂上两个互斥动作, 徒增冲突。 */
export const HOTKEY_ACTIONS: HotkeyAction[] = [
  { id: 'prevPage', label: '上一页', scope: 'both', hint: '分页模式向左翻页；滚动模式上移整页' },
  { id: 'nextPage', label: '下一页', scope: 'both', hint: '分页模式向右翻页；滚动模式下移整页' },
  { id: 'prevChapter', label: '上一章', scope: 'both' },
  { id: 'nextChapter', label: '下一章', scope: 'both' },
  { id: 'chapterStart', label: '首页', scope: 'both', hint: '跳到本章开头' },
  { id: 'chapterEnd', label: '尾页', scope: 'both', hint: '跳到本章末尾' },
  { id: 'catalog', label: '目录', scope: 'both' },
  { id: 'settings', label: '设置', scope: 'both' },
  { id: 'search', label: '搜索', scope: 'both', hint: '打开页内搜索' },
  { id: 'speech', label: '朗读', scope: 'both', hint: '开始/暂停朗读' },
  { id: 'autoScroll', label: '自动滚动', scope: 'both', hint: '开关自动阅读' },
  { id: 'fullscreen', label: '全屏', scope: 'both' },
  { id: 'nightMode', label: '夜间', scope: 'both' },
  { id: 'back', label: '返回', scope: 'both', hint: '关闭弹层；无弹层时回到书架' },
  { id: 'none', label: '不操作', scope: 'both' },
]

export interface HotkeyKeyDefinition {
  /** 与 hotkeyIdFromEvent 返回的标识一致。 */
  id: string
  label: string
}

/** 常用键预设: 设置界面的下拉里先列这些, 方便快速选择。
 *  用户也可以直接**按下任意键**录入, 不限于此表。 */
export const HOTKEY_KEYS: HotkeyKeyDefinition[] = [
  { id: 'ArrowUp', label: '上键' },
  { id: 'ArrowDown', label: '下键' },
  { id: 'ArrowLeft', label: '左键' },
  { id: 'ArrowRight', label: '右键' },
  { id: 'Space', label: '空格' },
  { id: 'PageUp', label: 'PgUp' },
  { id: 'PageDown', label: 'PgDn' },
  { id: 'Home', label: 'Home' },
  { id: 'End', label: 'End' },
  { id: 'Enter', label: '回车' },
  { id: 'Tab', label: 'Tab' },
  { id: 'Backspace', label: '退格' },
  { id: 'Delete', label: 'Del' },
  { id: 'Escape', label: 'Esc' },
  { id: 'F11', label: 'F11' },
  { id: 'Control+f', label: 'Ctrl+F' },
  { id: 'MouseMiddle', label: '鼠标中键' },
  { id: 'Mouse4', label: '鼠标侧键1' },
  { id: 'Mouse5', label: '鼠标侧键2' },
  { id: 'WheelUp', label: '滚轮上' },
  { id: 'WheelDown', label: '滚轮下' },
]

export const HOTKEY_ACTION_MAP: Record<string, HotkeyAction> = Object.fromEntries(
  HOTKEY_ACTIONS.map((action) => [action.id, action]),
)

/* ─── 按键标识 ───
 *  标识格式: 修饰键(固定顺序 Control+Alt+Shift+Meta) + 主键, 用 + 连接。
 *  例: 'ArrowDown'、'Space'、'Control+f'、'Control+Shift+k'。
 *  顺序固定是为了让同一组合只有一种写法, 去重与比较才能直接比字符串。
 *  修饰键名用 'Control'(与 DOM 的 ctrlKey 及既有存储一致), 显示时才写成 Ctrl。 */

const MODIFIER_NAMES = ['Control', 'Alt', 'Shift', 'Meta'] as const

/** 修饰键本身不能作为主键绑定(只按 Ctrl 不该触发任何功能)。 */
const BARE_MODIFIER_KEYS = new Set(['Control', 'Alt', 'Shift', 'Meta', 'AltGraph', 'CapsLock', 'Dead'])

/** 主键的显示名。未列出的按原样显示(如 F5、k、1)。 */
const KEY_LABELS: Record<string, string> = {
  ArrowUp: '上键',
  ArrowDown: '下键',
  ArrowLeft: '左键',
  ArrowRight: '右键',
  Space: '空格',
  Escape: 'Esc',
  PageUp: 'PgUp',
  PageDown: 'PgDn',
  Enter: '回车',
  Backspace: '退格',
  Delete: 'Del',
  Insert: 'Ins',
  Home: 'Home',
  End: 'End',
  Tab: 'Tab',
  Control: 'Ctrl',
  MouseMiddle: '鼠标中键',
  Mouse4: '鼠标侧键1',
  Mouse5: '鼠标侧键2',
  WheelUp: '滚轮上',
  WheelDown: '滚轮下',
}

/** 主键标准化: 空格统一成 Space, 单字符统一小写(避免 Shift 造成大小写抖动)。 */
function normalizeBaseKey(key: string): string {
  if (key === ' ' || key === 'Spacebar') return 'Space'
  if (key.length === 1) return key.toLowerCase()
  return key
}

/** 校验一个标识是否合法(存储可能被手工编辑, 不能直接信任)。 */
export function isValidHotkeyId(id: unknown): id is string {
  if (typeof id !== 'string' || !id) return false
  const parts = id.split('+')
  if (parts.length > MODIFIER_NAMES.length + 1) return false
  const base = parts[parts.length - 1]
  if (!base || base.length > 20) return false
  if ((MODIFIER_NAMES as readonly string[]).includes(base)) return false
  const modifiers = parts.slice(0, -1)
  if (new Set(modifiers).size !== modifiers.length) return false
  return modifiers.every((name) => (MODIFIER_NAMES as readonly string[]).includes(name))
}

/** 修饰键在界面上的显示名。 */
const MODIFIER_LABELS: Record<string, string> = {
  Control: 'Ctrl',
  Meta: 'Win',
}

/** 标识 → 显示标签。'Control+Shift+k' → 'Ctrl+Shift+K'。 */
export function hotkeyLabel(keyId: string): string {
  const parts = keyId.split('+')
  const base = parts[parts.length - 1]
  const label = KEY_LABELS[base] || (base.length === 1 ? base.toUpperCase() : base)
  const modifiers = parts.slice(0, -1).map((name) => MODIFIER_LABELS[name] || name)
  return [...modifiers, label].join('+')
}
/** 事件目标的最小形状。抽成这样是为了在无 DOM 的环境里可测 —— 本仓库的 vitest
 *  没有 jsdom, 而下面两个判定正是「侧键失灵」这类故障的根源, 必须锁住。
 *
 *  参数类型写成 EventTarget 的宽化形式: 真实调用点传的是 MouseEvent.target,
 *  而它还有 appendChild 之类的成员, 用结构更窄的接口会让调用方过不了类型检查。 */
interface HotkeyTargetLike {
  isContentEditable?: boolean
  closest?: (selectors: string) => unknown
}

/** 把任意事件目标收窄成可判定的形状(非元素目标如 window 直接当无匹配)。 */
function asHotkeyTarget(target: unknown): HotkeyTargetLike | null {
  if (!target || typeof target !== 'object') return null
  return target as HotkeyTargetLike
}

/** 滚轮: 鼠标悬停在可交互控件上时不当作快捷键。
 *
 *  这里包含 button 是正确的 —— 鼠标停在面板/按钮上时, 滚动必须归它们自己
 *  (目录与设置都是长列表), 否则弹出面板滚不动。 */
export function isPointerHotkeyBlocked(target: unknown): boolean {
  const element = asHotkeyTarget(target)
  if (!element?.closest) return false
  return Boolean(element.closest('input, textarea, select, button, .reader-context-menu'))
}

/** 中键/侧键: 只排除「正在输入文本」, **不**包含 button 与右键菜单。
 *
 *  与滚轮的规则刻意不同。中键/侧键是独立按键: 鼠标恰好停在某个按钮上, 并不表示
 *  用户想操作那个按钮。若沿用滚轮那套规则, 会造成两个真实故障:
 *    1. 设置面板里录入侧键时, 鼠标必然停在「录入按键」那个 <button> 上 —— 事件被
 *       直接放弃, 于是**不阻止默认行为**, 侧键触发浏览器前进/后退; 本应用用 hash
 *       路由, hash 一变就跳路由、设置面板被卸载, 用户根本录不完一个侧键。
 *    2. 阅读页鼠标停在工具栏按钮上时, 已绑定的侧键快捷键整个失效。
 *  只挡输入框与可编辑区 —— 那种场景下按键确实该归文本编辑。 */
export function isMouseButtonHotkeyBlocked(target: unknown): boolean {
  const element = asHotkeyTarget(target)
  if (!element?.closest) return false
  if (element.isContentEditable) return true
  return Boolean(element.closest('input, textarea, select'))
}

/** 按键 → 已绑定动作列表。顺序有意义: 靠前的优先被选中。 */
export type HotkeyBindings = Record<string, HotkeyActionId[]>

/** 默认绑定。翻页动作跨模式通用, 因此一个键只需绑一个动作。 */
export const DEFAULT_HOTKEY_BINDINGS: HotkeyBindings = {
  ArrowUp: ['prevPage'],
  ArrowDown: ['nextPage'],
  ArrowLeft: ['prevChapter'],
  ArrowRight: ['nextChapter'],
  Space: ['nextPage'],
  PageUp: ['prevPage'],
  PageDown: ['nextPage'],
  Home: ['chapterStart'],
  End: ['chapterEnd'],
  Escape: ['back'],
  F11: ['fullscreen'],
  'Control+f': ['search'],
}

/** 固定键位: Esc 只属于「返回」, 不可解绑、不可改绑到别的功能。
 *
 *  为什么要锁: Esc 既是关闭弹层/回书架的约定键, 又是设置面板「录入按键」的取消键
 *  (见 ReadSettings 的 handleCaptureKeydown)。一旦被挪作他用, 用户会同时失去
 *  「返回」和「退出录入」两个操作。
 *
 *  注意锁的只是**键**, 不是功能: 「返回」仍可以额外绑到侧键等别的键位 —— 多一个
 *  返回入口不影响 Esc 的语义, 没必要一起禁掉。与 DEFAULT_HOTKEY_BINDINGS 分开表达,
 *  因为默认值用户可以改, 固定值不可以。 */
export const FIXED_HOTKEY_BINDINGS: HotkeyBindings = { Escape: ['back'] }

const FIXED_HOTKEY_KEYS = new Set(Object.keys(FIXED_HOTKEY_BINDINGS))

/** 该键是否被固定(不可解绑、不可改绑)。 */
export function isFixedHotkeyKey(keyId: string): boolean {
  return FIXED_HOTKEY_KEYS.has(keyId)
}

/** 修饰键前缀 + 主键 → 标识。顺序固定(见上), 保证同一组合只有一种写法。 */
function withModifiers(
  base: string,
  event: { ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean; shiftKey?: boolean },
): string | null {
  const modifiers: string[] = []
  if (event.ctrlKey) modifiers.push('Control')
  if (event.altKey) modifiers.push('Alt')
  if (event.shiftKey) modifiers.push('Shift')
  if (event.metaKey) modifiers.push('Meta')
  const id = [...modifiers, base].join('+')
  return isValidHotkeyId(id) ? id : null
}

/** 从键盘事件取出按键标识。
 *
 *  接受**任意键**, 让用户能按自己的习惯录入(见设置界面的「录入按键」)。
 *  只拒绝两类: 纯修饰键(只按 Ctrl 没有语义), 以及无法识别的主键。
 *  空白键位由 resolveHotkeyAction 兜底 —— 没绑定的键返回 null, 不会被拦截。 */
export function hotkeyIdFromEvent(event: {
  key: string
  ctrlKey?: boolean
  metaKey?: boolean
  altKey?: boolean
  shiftKey?: boolean
}): string | null {
  const raw = event.key
  if (!raw || BARE_MODIFIER_KEYS.has(raw)) return null
  const base = normalizeBaseKey(raw)
  if (!base) return null
  return withModifiers(base, event)
}

/** 单按 Alt 或 F10 是否应该阻止浏览器的系统菜单默认行为。
 *
 *  Windows/WebView 里两者都会短暂把焦点交给系统菜单；阅读页没有菜单，
 *  这会让随后的滚动/翻页输入被吞掉。Alt+E 这类组合不属于单按，仍放行给
 *  桌面老板键和普通快捷键。 */
export function shouldPreventSystemMenuKey(event: {
  key: string
  ctrlKey?: boolean
  metaKey?: boolean
  altKey?: boolean
  shiftKey?: boolean
  repeat?: boolean
}): boolean {
  return (event.key === 'Alt' || event.key === 'F10')
    && !event.ctrlKey
    && !event.metaKey
    && !event.shiftKey
    && !event.repeat
}

/* ─── 鼠标键位 ───
 *  左键(button 0)与右键(button 2)刻意不参与: 它们是点击翻页、呼出控件与
 *  自定义右键菜单的载体, 绑成快捷键会把日常操作全劫持掉。
 *  可用的是中键、两个侧键与滚轮方向。 */

/** DOM `MouseEvent.button` → 标识。未列出的按键(左/右/未知)返回 undefined。 */
const MOUSE_BUTTON_IDS: Record<number, string> = {
  1: 'MouseMiddle',
  3: 'Mouse4',
  4: 'Mouse5',
}

/** 会被"松开时触发默认行为"的鼠标键位(中键自动滚动、侧键前进后退)。
 *
 *  滚轮不在内 —— 它没有 mousedown/mouseup 语义, 不存在"按住改主意"的窗口。 */
export const MOUSE_BUTTON_KEY_IDS = ['MouseMiddle', 'Mouse4', 'Mouse5'] as const

/** 去掉修饰键前缀, 只留主键。`Control+Mouse4` → `Mouse4`。
 *
 *  为什么"录入鼠标键"的场景必须按裸键名处理:
 *    用户按 Ctrl+侧键1 录入, 绑定的是 `Control+Mouse4`; 但松开时通常先松 Ctrl
 *    再松侧键 —— 那一刻 mouseup 的标识退化成裸的 `Mouse4`。阅读页按 `Mouse4`
 *    查绑定会查不到, 于是**不拦截**, 侧键照旧触发浏览器前进/后退; 本应用用 hash
 *    路由, hash 一变就跳路由、设置面板被卸载。所以录制后的抑制窗口必须记裸键名,
 *    否则永远匹配不上退化的标识。 */
export function bareMouseButtonKeyId(keyId: string): string {
  const parts = keyId.split('+')
  return parts[parts.length - 1] || ''
}

/** 该键位是否属于鼠标键(中键/两侧键), 容忍修饰键前缀。 */
export function isMouseButtonKeyId(keyId: string): boolean {
  return (MOUSE_BUTTON_KEY_IDS as readonly string[]).includes(bareMouseButtonKeyId(keyId))
}

/** 从鼠标按下事件取出按键标识(中键 / 侧键)。 */
export function hotkeyIdFromMouseEvent(event: {
  button: number
  ctrlKey?: boolean
  metaKey?: boolean
  altKey?: boolean
  shiftKey?: boolean
}): string | null {
  const base = MOUSE_BUTTON_IDS[event.button]
  if (!base) return null
  return withModifiers(base, event)
}

/** 从滚轮事件取出方向标识。
 *
 *  Ctrl+滚轮已被阅读页的「字号缩放」占用(见 handleReaderFontSizeWheel),
 *  这里必须让路, 否则设置字号会同时触发绑定的滚轮动作。 */
export function hotkeyIdFromWheelEvent(event: {
  deltaX: number
  deltaY: number
  ctrlKey?: boolean
  metaKey?: boolean
  altKey?: boolean
  shiftKey?: boolean
}): string | null {
  if (event.ctrlKey) return null
  // 触控板横向滑动取主轴: 两轴都非零时以绝对值大的为准。
  const delta = Math.abs(event.deltaY) >= Math.abs(event.deltaX) ? event.deltaY : event.deltaX
  if (!Number.isFinite(delta) || delta === 0) return null
  return withModifiers(delta > 0 ? 'WheelDown' : 'WheelUp', event)
}

/** 弹层(目录/设置/书架/换源等)打开时, 哪些动作依然要执行。
 *
 *  面板开关类必须是 toggle 语义 —— 用「目录」键打开目录后, 再按同一键就该关掉它,
 *  否则快捷键只能呼出不能关闭。若此时开着的是别的面板, `togglePanel` 会切到目录。
 *
 *  其余动作(翻页/章节跳转/朗读等)在弹层打开时一律拦掉, 避免对着目录误触翻页。 */
const ACTIONS_ALLOWED_WHILE_PANEL_OPEN: HotkeyActionId[] = [
  // 界面级动作, 与旧实现一致(F11 / Ctrl+F 原本就在弹层检查之前)
  'fullscreen',
  'search',
  // 面板开关: 让同名键可以关掉自己打开的面板
  'catalog',
  'settings',
]

/** 弹层打开时该动作是否仍应生效。 */
export function isActionAllowedWhilePanelOpen(action: HotkeyActionId): boolean {
  return ACTIONS_ALLOWED_WHILE_PANEL_OPEN.includes(action)
}

/* ─── 录入态 ───
 *  设置面板点开「录入按键」后, 运行时的快捷键派发必须整体让路。
 *
 *  为什么不能只靠「弹层打开」拦截: 面板开关类动作(catalog/settings/search/
 *  fullscreen)在弹层打开时是**故意放行**的, 否则用同一个键关不掉自己打开的面板。
 *  于是「把鼠标侧键改绑到目录」时, 按侧键会先被 ReaderView 的处理器(注册更早、
 *  同为 window 捕获阶段)接走、顺手切换面板, 再把设置面板连根卸载。
 *  录入与运行是两个互斥状态, 用显式标志表达, 比在允许列表里做特例更可靠。 */
let hotkeyCaptureActive = false

export function setHotkeyCaptureActive(active: boolean) {
  hotkeyCaptureActive = active
}

export function isHotkeyCaptureActive(): boolean {
  return hotkeyCaptureActive
}

/** 取出该按键在当前模式下应执行的动作(第一个适用者); 无适用动作返回 null。 */
export function resolveHotkeyAction(
  bindings: HotkeyBindings,
  keyId: string,
  mode: ReadingModeKind,
): HotkeyActionId | null {
  const actions = bindings[keyId]
  if (!actions?.length) return null
  for (const id of actions) {
    const action = HOTKEY_ACTION_MAP[id]
    if (!action) continue
    if (action.scope === 'both' || action.scope === mode) return id
  }
  return null
}

/** 该鼠标键在当前模式下是否有**可执行**的快捷键动作(仅解析, 不执行)。
 *
 *  用它决定是否接管鼠标键的默认行为: 只有用户真的把某个键绑上了动作才拦,
 *  未绑定的键保留浏览器原本的行为(侧键前进/后退、中键自动滚动)。
 *
 *  抽成正式导出函数而不是在视图里内联, 是为了能被单测直接锁住 —— 否则测试只能
 *  复刻一份同样的判定, 改了实现测试也不会失败(那种"复刻式测试"是自欺)。
 *
 *  刻意**不**用「最近一次消费的时间戳」做保护窗口。时间窗有两个绕不过去的
 *  缺陷: 一是不区分按键 —— 中键被消费后同一窗口内松开未绑定的侧键也会被拦;
 *  二是覆盖不了长按 —— 按住超过窗口长度再松开就直接漏掉, 侧键照旧触发导航。
 *  绑定状态本身才是唯一可靠的依据。 */
export function mouseButtonHotkeyAction(
  bindings: HotkeyBindings,
  event: {
    button: number
    ctrlKey?: boolean
    metaKey?: boolean
    altKey?: boolean
    shiftKey?: boolean
  },
  mode: ReadingModeKind,
): HotkeyActionId | null {
  // 录入态: 这次的鼠标键属于「设置快捷键」, 不当作运行时快捷键。
  if (hotkeyCaptureActive) return null
  const keyId = hotkeyIdFromMouseEvent(event)
  if (!keyId) return null
  const action = resolveHotkeyAction(bindings, keyId, mode)
  // 'none' = 用户显式要求该键不做事, 与键盘一致: 不拦截, 交还浏览器。
  if (!action || action === 'none') return null
  return action
}

/** 校验并归一化持久化的绑定。
 *
 *  按键不再限定于预设表 —— 用户可以录入任意键, 所以这里保留所有**合法标识**
 *  (见 isValidHotkeyId), 同时丢弃非法标识与未知动作。内置默认键若在存储里
 *  缺失, 回落到默认值; 用户自建的键只要存储里有就保留。
 *  存储可能来自旧版本或被手工编辑, 不能直接信任。 */
export function normalizeHotkeyBindings(raw: unknown): HotkeyBindings {
  const result: HotkeyBindings = {}
  const source = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>

  const collect = (list: unknown): HotkeyActionId[] => {
    if (!Array.isArray(list)) return []
    const seen = new Set<HotkeyActionId>()
    list.forEach((item) => {
      if (typeof item !== 'string') return
      if (!HOTKEY_ACTION_MAP[item]) return
      seen.add(item as HotkeyActionId)
    })
    return Array.from(seen)
  }

  // 先收用户存储里所有合法按键(含自定义键)。
  Object.keys(source).forEach((keyId) => {
    if (!isValidHotkeyId(keyId)) return
    result[keyId] = collect(source[keyId])
  })

  // 内置默认键: 存储里完全没有时才回落默认值, 显式清空([])仍保持为空。
  Object.keys(DEFAULT_HOTKEY_BINDINGS).forEach((keyId) => {
    if (!(keyId in source)) result[keyId] = [...DEFAULT_HOTKEY_BINDINGS[keyId]]
  })

  // 固定键最后写入: 存储可能被手工改过(例如把 Esc 绑成别的动作), 一律拉回固定值,
  // 否则设置界面显示的和运行时生效的会是两套。
  Object.keys(FIXED_HOTKEY_BINDINGS).forEach((keyId) => {
    result[keyId] = [...FIXED_HOTKEY_BINDINGS[keyId]]
  })

  return result
}

/** 当前绑定是否与默认值一致(用于界面上的「默认 / 自定义」状态)。
 *  自定义键只要存在就算偏离默认。 */
export function isDefaultHotkeyBindings(bindings: HotkeyBindings): boolean {
  const keys = new Set([...Object.keys(DEFAULT_HOTKEY_BINDINGS), ...Object.keys(bindings)])
  for (const keyId of keys) {
    const current = bindings[keyId] || []
    const preset = DEFAULT_HOTKEY_BINDINGS[keyId] || []
    if (current.length !== preset.length) return false
    if (!current.every((id, index) => id === preset[index])) return false
  }
  return true
}

/** 某个按键在给定模式下会「适用」的所有动作。
 *  运行时只执行第一个(resolveHotkeyAction), 因此长度 > 1 即为冲突:
 *  后面的动作在这个模式下永远不会触发。设置界面用「功能→按键」表达,
 *  用户看不到隐藏顺序, 必须显式提示, 否则会以为绑上就生效。 */
export function applicableActionsFor(
  bindings: HotkeyBindings,
  keyId: string,
  mode: ReadingModeKind,
): HotkeyActionId[] {
  const actions = bindings[keyId]
  if (!actions?.length) return []
  return actions.filter((id) => {
    const action = HOTKEY_ACTION_MAP[id]
    return Boolean(action) && (action.scope === 'both' || action.scope === mode)
  })
}

/** 该按键在某个模式下是否存在冲突(有多个适用动作)。 */
export function hasHotkeyConflict(
  bindings: HotkeyBindings,
  keyId: string,
  mode: ReadingModeKind,
): boolean {
  return applicableActionsFor(bindings, keyId, mode).length > 1
}

/** 列出所有冲突。设置界面据此给对应的按键标签加警示标记。 */
export function listHotkeyConflicts(
  bindings: HotkeyBindings,
): Array<{ keyId: string; mode: ReadingModeKind; actions: HotkeyActionId[] }> {
  const modes: ReadingModeKind[] = ['paged', 'scroll']
  const conflicts: Array<{ keyId: string; mode: ReadingModeKind; actions: HotkeyActionId[] }> = []
  // 遍历实际存在的按键(含用户自定义键), 不只预设表。
  Object.keys(bindings).forEach((keyId) => {
    modes.forEach((mode) => {
      const actions = applicableActionsFor(bindings, keyId, mode)
      if (actions.length > 1) conflicts.push({ keyId, mode, actions })
    })
  })
  return conflicts
}

/** 把一个按键绑到某功能上, **追加到末尾**(保留已有功能的优先次序)。
 *
 *  之所以不插到最前: 同一按键可绑多个功能, 运行时只取第一个适用的。若插到最前,
 *  用户给「目录」绑上键就会把上键默认的翻页覆盖掉 —— 那是更常用的动作, 反直觉。
 *  追加则保证原有行为不变, 新功能在同模式已被占用时不触发; 这种冲突由界面
 *  显式提示(见 listHotkeyConflicts), 而不是悄悄改变已有行为。
 *  「不操作」(none) 与新功能互斥, 绑定时摘除。 */
export function bindActionToKey(
  bindings: HotkeyBindings,
  keyId: string,
  actionId: HotkeyActionId,
): HotkeyBindings {
  // Esc 是固定键: 既不接受新动作, 也不能被解绑。往别的键上绑「返回」仍然允许。
  if (isFixedHotkeyKey(keyId)) return bindings
  const current = bindings[keyId] || []
  const rest = current.filter((id) => id !== actionId && id !== 'none')
  return normalizeHotkeyBindings({ ...bindings, [keyId]: [...rest, actionId] })
}

/** 解绑: 从该按键的动作列表里去掉一个功能。 */
export function unbindActionFromKey(
  bindings: HotkeyBindings,
  keyId: string,
  actionId: HotkeyActionId,
): HotkeyBindings {
  // 固定键不能解绑; 绑在别的键上的「返回」照常可以摘掉。
  if (isFixedHotkeyKey(keyId)) return bindings
  const current = bindings[keyId] || []
  return normalizeHotkeyBindings({ ...bindings, [keyId]: current.filter((id) => id !== actionId) })
}
