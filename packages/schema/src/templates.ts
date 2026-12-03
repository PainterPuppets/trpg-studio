// 默认车卡：三种通用调查员模板（侦查系 / 战斗系 / 社交系），任何模组都能用。
// 属性按 7 版常见分布给定；HP、MP、理智由属性推导：HP = (体质+体型)/10，MP = 意志/5，理智 = 意志。
import type { Investigator } from './world'

export interface InvestigatorTemplate {
  id: string
  label: string
  blurb: string
  make(name?: string): Investigator
}

type Stats = Record<'力量' | '体质' | '体型' | '敏捷' | '外貌' | '智力' | '意志' | '教育' | '幸运' | '信用评级', number>

export function derived(stats: Partial<Stats>) {
  const s = (k: keyof Stats) => stats[k] ?? 50
  return { hp: Math.floor((s('体质') + s('体型')) / 10), mp: Math.floor(s('意志') / 5), san: s('意志') }
}

const tpl = (id: string, label: string, blurb: string, base: { name: string; occupation: string; age: number; public: string; stats: Stats; skills: Record<string, number>; money: number }): InvestigatorTemplate => ({
  id,
  label,
  blurb,
  make: (name) => ({ id, name: name?.trim() || base.name, occupation: base.occupation, age: base.age, public: base.public, values: { ...derived(base.stats), money: base.money, stats: { ...base.stats }, skills: { ...base.skills } }, items: [] }),
})

export const INVESTIGATOR_TEMPLATES: InvestigatorTemplate[] = [
  tpl('tpl-investigator', '侦查系', '眼尖、会查资料、会开锁。适合搜证和跑图书馆。', {
    name: '伊迪丝·格雷',
    occupation: '私家侦探',
    age: 34,
    public: '前报社记者，转行做私家侦探。习惯随身带笔记本，相信细节不会说谎。',
    stats: { 力量: 45, 体质: 55, 体型: 55, 敏捷: 60, 外貌: 50, 智力: 80, 意志: 60, 教育: 70, 幸运: 55, 信用评级: 25 },
    skills: { 侦查: 70, 图书馆使用: 65, 聆听: 55, 心理学: 50, 追踪: 40, 锁匠: 45, 潜行: 40, 法律: 30, 话术: 30, 说服: 25, 摄影: 30, 斗殴: 30, 手枪: 35, 闪避: 35, 克苏鲁神话: 0 },
    money: 20,
  }),
  tpl('tpl-fighter', '战斗系', '身强体壮、能打能扛。适合正面冲突和危险场合。', {
    name: '杰克·莫兰',
    occupation: '退伍军人',
    age: 29,
    public: '从法国战场回来的老兵，沉默寡言，睡眠很浅。现在给人当保镖和司机。',
    stats: { 力量: 75, 体质: 70, 体型: 65, 敏捷: 65, 外貌: 45, 智力: 55, 意志: 55, 教育: 45, 幸运: 50, 信用评级: 15 },
    skills: { 斗殴: 70, 手枪: 60, 步枪: 55, 闪避: 45, 急救: 45, 恐吓: 45, 攀爬: 45, 投掷: 40, 跳跃: 35, 汽车驾驶: 45, 侦查: 40, 聆听: 45, 潜行: 30, 克苏鲁神话: 0 },
    money: 12,
  }),
  tpl('tpl-talker', '社交系', '能说会道、看人很准。适合问话、套话和打通关系。', {
    name: '玛格丽特·温斯洛',
    occupation: '社交名媛',
    age: 26,
    public: '出身富裕家庭，社交圈很广，喜欢打听别人的秘密，也善于保守自己的。',
    stats: { 力量: 40, 体质: 50, 体型: 45, 敏捷: 55, 外貌: 80, 智力: 65, 意志: 65, 教育: 70, 幸运: 60, 信用评级: 60 },
    skills: { 魅惑: 70, 说服: 60, 话术: 60, 心理学: 60, 估价: 40, 历史: 35, 艺术: 40, 图书馆使用: 35, 侦查: 40, 聆听: 40, 骑术: 30, 闪避: 30, 克苏鲁神话: 0 },
    money: 50,
  }),
]

export const isTemplateId = (id: string) => INVESTIGATOR_TEMPLATES.some((t) => t.id === id)
