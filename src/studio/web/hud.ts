import type { GuidanceCode } from "./exercises/types.js";

const GUIDANCE_TEXT: Readonly<Record<GuidanceCode, string>> = {
  "no-pose": "没有看到你：请面向光源，退后半步，让上半身进入画面",
  "frame-shoulders": "请退后半步，让双肩和双肘进入画面",
  "frame-wrists": "请把双手抬到画面内，或退后半步让手腕入镜",
  "frame-legs": "请后退约 1.5-2 米，让髋、膝、脚踝完整入镜",
  "frame-head": "请坐正并退后半步，让面部和双肩进入画面",
  "relax-arms": "双手自然放下，只动肩膀",
  "keep-head": "保持头部稳定，用肩膀完成耸肩",
  "start-rest": "双手自然放下，坐正或站直，准备开始",
  "start-stand": "站直，双脚与肩同宽，准备开始",
  "raise-arms": "双手举过头顶",
  hold: "保持住",
  "lower-arms": "慢慢放下双手",
  "squat-down": "下蹲，膝盖朝脚尖方向",
  "squat-deeper": "再蹲低一点",
  "stand-up": "起身站直",
  "stand-tall": "站直，完成一次",
  "shrug-ready": "双肩放松，准备耸肩",
  "shrug-up": "双肩向耳朵方向耸起",
  "shrug-hold": "在最高点停一下",
  "shrug-down": "慢慢放松落下",
  "neck-center": "坐正，下巴回到正前方，保持不动",
  "neck-write": "用下巴慢慢写「米」：横、竖、撇、捺",
  "neck-done": "这个「米」写完了，回正再写一个",
};

const PHASE_TEXT: Readonly<Record<string, string>> = {
  framing: "机位调整",
  calibrating: "姿态校准",
  "awaiting-rest": "准备起手",
  ready: "已就绪",
  raising: "抬臂中",
  holding: "顶峰保持",
  lowering: "回落复位",
  up: "耸肩到位",
  down: "放松回落",
  standing: "站立就绪",
  descending: "下蹲中",
  bottom: "蹲底到位",
  ascending: "起身中",
  centering: "回正",
  writing: "写「米」中",
};

export function formatGuidance(code: GuidanceCode | null): string {
  if (!code) {
    return "保持自然呼吸，跟随画面提示完成动作";
  }
  return GUIDANCE_TEXT[code];
}

export function formatPhase(phase: string): string {
  return PHASE_TEXT[phase] ?? phase;
}
