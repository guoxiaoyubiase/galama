import { act } from './bridge.js';
import { group, row, btn, para, section, rule, actions, dateStamp, size, toast } from './dom.js';

const label = { save: '手动备份', reset: '重置前', restore: '恢复前' };
const stats = r => r.spaces + ' 段对话 · ' + r.messages + ' 条消息 · ' + r.files + ' 份文件';

export async function storageDialog(ui, p, add) {
  const data = await act('checkpoints', { op: 'list' });
  const change = (op, item) => {
    const restore = op === 'restore';
    const action = restore ? '备份并恢复' : '备份并重置';
    const note = restore
      ? '恢复到 ' + dateStamp(item.ts) + '，任务不会自动执行。'
      : '重新开始，清空小狐娘的对话、事项、记忆、跟进和个人设置。';
    return ui.ask(
      restore ? '恢复这份备份？' : '重置小狐娘？',
      note +
        '\n先备份当前的 ' +
        stats(data) +
        '。未发送的草稿和临时附件会清空。保留的附件随对话备份，恢复后须重新开启自动回读。私聊将断开，操作将逐次确认。ZCode 项目和原生任务不会改变。',
      async () => {
        const result = await act('checkpoints', { op, id: item?.id, revision: data.revision, confirm: true });
        ui.seek();
        ui.closePanel();
        await ui.refresh();
        await ui.showRail('activity');
        ui.end();
        toast(
          (restore ? '已恢复' : '已重置') +
            '，原数据已备份' +
            (result.recovered ? '。另存了 ' + result.recovered + ' 份交付文件' : ''),
        );
      },
      action,
      true,
    );
  };
  const save = btn(
    '立即备份',
    null,
    async () => {
      save.disabled = true;
      try {
        await act('checkpoints', { op: 'save' });
        await ui.renderPanel(p);
        toast('已保存本机备份');
      } finally {
        save.disabled = false;
      }
    },
    'primary',
  );
  add(
    section('本机数据'),
    para(stats(data), 'ink'),
    para(
      '备份包含聊天、记忆、事项、设置和已核对的交付文件。仅保存在本机，模型用量单独保留。后台执行会话副本不随备份恢复。',
    ),
    actions(
      save,
      btn('重置小狐娘', null, () => change('reset'), 'danger'),
    ),
    rule(),
    section('已保存的备份'),
  );
  if (!data.backups.length) add(para('首次重置或恢复前，会自动保存一份。'));
  for (const item of data.backups) {
    const title = label[item.reason] + ' · ' + dateStamp(item.ts);
    add(
      group(
        row('folder', title, stats(item) + ' · ' + size(item.bytes)),
        item.files > item.copied
          ? para('有 ' + (item.files - item.copied) + ' 份文件已移动、改动或不在本机交付目录，仅保留记录。')
          : null,
        actions(
          btn('恢复', null, () => change('restore', item)),
          btn(
            '删除备份',
            null,
            () =>
              ui.ask(
                '删除这份备份？',
                title + '\n只会移除所选备份，删除后无法撤销。',
                async () => {
                  await act('checkpoints', {
                    op: 'delete',
                    id: item.id,
                    confirm: true,
                    revision: data.revision,
                  });
                  await ui.back();
                  toast('已删除这份备份');
                },
                '删除备份',
                true,
              ),
            'flat',
          ),
        ),
      ),
    );
  }
  return '备份与恢复';
}
