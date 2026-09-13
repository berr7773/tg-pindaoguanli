export type ContentFormat = 'BRIEF' | 'STEPS' | 'PITFALLS' | 'COMPARE' | 'TROUBLESHOOT';

export const contentFormats: Array<{ value: ContentFormat; label: string; hint: string }> = [
  { value: 'BRIEF', label: '结论短讯', hint: '180–240 字，第一句给判断' },
  { value: 'STEPS', label: '实操步骤', hint: '带路径或命令的动作清单' },
  { value: 'PITFALLS', label: '避坑清单', hint: '场景、错法、正确做法' },
  { value: 'COMPARE', label: '参数对比', hint: '只比 2–3 项，最后给结论' },
  { value: 'TROUBLESHOOT', label: '故障排查', hint: '现象 → 原因 → 处理' },
];

export const primaryPromptPlaceholder = `【人设】你是该领域的实操编辑，给要办事的人看，不写公关稿。
【受众】有基础经验的个人或小团队。
【语气】短句、断论、可执行；不用「赋能」「生态」。
【禁写】不编造价格和未公开数据；不辱骂竞品；不用表情包式结尾。
【结构】第一句结论，中间依据或步骤，最后一项可执行动作。`;

export const secondaryPromptPlaceholder = `【领域】只写本二级分类的产品与场景，不写成一级的泛综述。
【必写】具体对象名 + 一个可执行动作 + 一个数字或限制。
【术语】用官方中文名，首次可括英文。
【差异化】不要用一半篇幅写兄弟分类或竞品长对比。`;

export function contentFormatLabel(value?: string | null) {
  return contentFormats.find((item) => item.value === value)?.label ?? '实操步骤';
}
