const IDLE = '待操作';
const START = '刷新全部';
const LABEL = '视频数据刷新';

const MODES = new Map([[START, 'all'], ['刷新已勾选', 'selected'], ['刷新未获取', 'missing']]);

function plain(value) {
  if (Array.isArray(value)) return value.map(plain).join('');
  return String(value?.text ?? value ?? '').trim();
}

function createHandler({ read, update, run, busy }) {
  let checking = false;
  return async function check() {
    if (checking) return;
    checking = true;
    try {
      const cells = (await read()).map(plain);
      if (cells[0] !== LABEL || !MODES.has(cells[1])) return;
      // Consume the instruction before any billable work. Status writes never trigger a job.
      if (busy()) return await update(IDLE, '已有任务运行中，未重复启动');
      await update(IDLE, '正在刷新，请勿排序或插入行');
      const ack = (await read()).map(plain);
      if (ack[0] !== LABEL || ack[1] !== IDLE) return;
      let result;
      try {
        const job = await run(MODES.get(cells[1]));
        result = '已更新 ' + job.updated + '/' + job.pending + ' 行';
        if (!job.pending) result = cells[1] + ' · 没有符合条件的视频';
        if (job.failed.length) result += '，失败 ' + job.failed.length;
        if (job.partial.length) result += '，部分保留 ' + job.partial.length;
      } catch {
        result = '刷新中断，请查看内容分析页';
      }
      const after = (await read()).map(plain);
      if (after[0] === LABEL && (MODES.has(after[1]) || after[1] === IDLE)) {
        const time = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 16).replace('T', ' ');
        await update(IDLE, result + ' · ' + time);
      }
    } finally {
      checking = false;
    }
  };
}

module.exports = { createHandler, LABEL, IDLE, START, MODES };
