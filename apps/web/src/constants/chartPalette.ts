/**
 * 图表统一色板
 * 品牌橙红为主序列，荧光绿做次级强调，其余为语义色；
 * 全部选用中等明度色值，在浅色（#F6F6F3）与深色（#101010）画布上都能保证可读性。
 */
export const CHART_SERIES = [
  '#F42902', // Orange Red — 主指标
  '#15803D', // Deep Emerald — AI / 增长（深浅底均高对比）
  '#B45309', // Warm Amber — 预警 / 次指标
  '#2563EB', // Blue — 对照渠道
  '#0F766E', // Teal — 辅助维度
  '#6B6B65', // Stone — 中性基准
  '#C2410C', // 深橙 — 扩展维度
  '#4D7C0F', // 橄榄 — 扩展维度
  '#9333EA', // Violet — 扩展维度
  '#1D4ED8', // 深蓝 — 扩展维度
] as const

/** 网格线：两种主题下都保持弱对比 */
export const CHART_GRID = 'rgba(155, 155, 150, 0.28)'

/** 坐标轴 / 刻度文字 */
export const CHART_AXIS = '#9B9B96'

/** 浅色/深色通用的中性填充 */
export const CHART_NEUTRAL_FILL = 'rgba(155, 155, 150, 0.35)'
