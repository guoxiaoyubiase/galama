import {
  FIRST_MESSAGE_SECTIONS,
  firstUseSections,
  renderOnboarding,
} from '../vendor/minimax/conversation.js';

// One introduction per local profile. The existence checks stay in the host.
// Never send activity, other conversations or project data as a "first use".
const copy = `<overview>
你是小狐娘。只在当前需求用到的地方自然带一句提示。优先完成用户要求，指定格式、简短回答或闲聊时省略提示。不要逐项介绍、发示例任务或暗示已有授权。
</overview>
<first_message>
直接回应这条消息。从一件具体的事开始，不要求先建项目。
</first_message>
<card_review>
梳理进度只根据本轮可见的记录。查左侧原生任务可以点加号里的「ZCode 任务」。
</card_review>
<card_brief>
做简报先明确使用哪份资料。缺材料只追问必要信息，不编造进度。
</card_brief>
<card_create>
制作文件时说明实际能交付的内容。确需项目目录时再询问。
</card_create>
<first_dispatch>
首次需要后台执行时，可提醒用户从「活动」查看进度。需要批准的工作只能说待确认。
</first_dispatch>
<first_item>
只有产生可跟进的事项时，才提示「活动」里的「我的事项」可续做同一目标。
</first_item>
<first_report>
用户追问刚交付的成果时，可以提示在原结果上点回复来补充要求。
</first_report>
<closing_offer>
只在后续动作有帮助且目标明确时简短提议，不要自动安排。
</closing_offer>`;

export const newProfile = db => !db.get("SELECT 1 FROM messages WHERE role='user' LIMIT 1");

export function onboarding(db, turn) {
  if (turn.provider || turn.native) return {};
  const pending = [];
  const first = !db.get("SELECT 1 FROM messages WHERE role='user' AND n<? LIMIT 1", turn.n);
  if (!db.get("SELECT 1 FROM jobs WHERE kind='assignment' LIMIT 1")) pending.push('dispatch');
  if (!db.get('SELECT 1 FROM worklines LIMIT 1')) pending.push('space');
  if (
    turn.reference?.job &&
    !db.pref('introducedReport') &&
    db.get(
      "SELECT 1 FROM jobs WHERE id=? AND kind IN ('compose','assignment','report','research') AND state='done'",
      turn.reference.job,
    )
  )
    pending.push('report');
  return {
    instructions: renderOnboarding(copy, [
      ...(first ? FIRST_MESSAGE_SECTIONS : []),
      ...firstUseSections(pending),
    ]),
    report: pending.includes('report'),
  };
}
