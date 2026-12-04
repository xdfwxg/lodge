// 起点实现：只会处理最简单的空格。
export const slugify = value => String(value).trim().replaceAll(' ', '-')
