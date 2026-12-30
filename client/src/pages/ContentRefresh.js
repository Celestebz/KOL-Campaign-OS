import React, { useEffect, useState } from 'react';
import axios from 'axios';
import { Button, Card, Space, Alert } from 'antd';
import { SyncOutlined } from '@ant-design/icons';

const endpoint = '/api/sync/feishu-sheet/content-refresh';

export default function ContentRefresh() {
  const [job, setJob] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (job && !job.running) return;
    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const { data } = await axios.get(endpoint);
        if (!cancelled) setJob(data);
      } catch {
        if (!cancelled) setError('无法获取刷新进度，请重新打开页面查看');
      }
    }, job ? 2500 : 0);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [job]);

  async function start() {
    setBusy(true);
    setError('');
    try {
      const { data } = await axios.post(endpoint, {}, { headers: { 'X-Content-Refresh': 'manual' } });
      setJob(data);
    } catch (err) {
      setError(err.response?.data?.error || '请求未确认，请重新打开页面查看进度');
    } finally { setBusy(false); }
  }

  return (
    <Card size="small" style={{ marginBottom: 16 }}>
      <Space direction="vertical">
        <Space wrap>
          <strong>BILTHARD · 飞书内容区</strong>
          <Button id="feishu-content-refresh" type="primary" icon={<SyncOutlined />}
            disabled={!job || busy || job.running} loading={busy || job?.running} onClick={start}>
            刷新全部视频数据
          </Button>
          <span>更新发布时间、播放量、点赞和评论。回填期间请勿排序或插入行。</span>
        </Space>
        {job?.phase && <div>{job.phase} · 已抓取 {job.done}/{job.total} 个链接 · 已写入 {job.updated} 行
          {job.partial.length > 0 && <div>部分字段保留原值的行号 {job.partial.join('、')}</div>}
          {job.failed.length > 0 && <div>未更新 {job.failed.length} 行（链接无效、已变动或抓取失败） · 行号 {job.failed.join('、')}</div>}
          {job.error && <Alert type="error" message={job.error} />}
        </div>}
        {error && <Alert type="warning" message={error} />}
      </Space>
    </Card>
  );
}
