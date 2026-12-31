import React, { useEffect, useState } from 'react';
import { Alert, Button, Card, Input, List, Modal, Space, Tag, Typography, message } from 'antd';
import axios from 'axios';

const path = '/api/sync/feishu-sheet/brands';
const send = async body => (await axios.post(path, body, {
  headers: { 'X-Sheet-Management': 'manual' }, timeout: 90000
})).data;

export default function SheetBrands() {
  const [items, setItems] = useState([]);
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [hidden, setHidden] = useState(false);
  const [preview, setPreview] = useState(null);
  const load = async () => setItems((await axios.get(path)).data);
  useEffect(() => {
    load().catch(e => e.response?.status === 403 ? setHidden(true) : setError('无法读取品牌表格，请重新加载'));
  }, []);
  if (hidden) return null;
  async function act(fn) {
    setBusy(true);
    setError('');
    try { await fn(); }
    catch (e) { setError(e.response?.data?.error || '操作未确认，请先重新加载检查状态'); }
    finally { setBusy(false); }
  }
  function connect() {
    act(async () => {
      const draft = {name:name.trim(),url:url.trim()};
      const row = await send({...draft,action:'inspect'});
      Modal.confirm({
        title: '连接 ' + row.name + ' · ' + row.title,
        content: <Space direction="vertical"><span>{row.mapping}</span><span>{row.controls}</span>
          <span>将订阅文档编辑事件并设置操作区。不会抓取视频。</span></Space>,
        okText: '确认连接', cancelText: '取消',
        onOk: () => act(async () => {
          await send({...draft,id:row.id,action:'connect'});
          setName(''); setUrl(''); await load(); message.success('表格已连接');
        })
      });
    });
  }
  return <Card size="small" title="飞书品牌表格" style={{marginBottom:24}}
    extra={<Button type="link" disabled={busy} onClick={()=>act(load)}>重新加载</Button>}>
    <Typography.Paragraph type="secondary">请先为两个应用授权。系统自动识别「内容区」或「已产出内容成效」，支持下方两种布局。此处操作单独生效。</Typography.Paragraph>
    <Space wrap>
      <Input aria-label="品牌名称" placeholder="品牌名称" maxLength={50} value={name} onChange={e=>setName(e.target.value)} style={{width:148}}/>
      <Input aria-label="飞书知识库表格链接" placeholder="粘贴飞书知识库表格链接" value={url} onChange={e=>setUrl(e.target.value)} style={{width:320,maxWidth:'65vw'}}/>
      <Button type="primary" disabled={busy||!name.trim()||!url.trim()} onClick={connect}>识别字段并连接</Button>
    </Space>
    {error && <Alert type="error" showIcon message={error}/>}
    {preview && <Alert type="info" showIcon closable onClose={()=>setPreview(null)} message={preview}/>}
    <List dataSource={items} locale={{emptyText:'尚未读取表格'}} renderItem={row => <List.Item key={row.id}>
      <Space direction="vertical" size={2}>
        <Space><a target="_blank" rel="noopener noreferrer" href={row.url}>{row.name} · {row.title} ↗</a>
          <Tag color={row.enabled?'green':'default'}>{row.enabled?'已启用':'已暂停'}</Tag></Space>
        <Typography.Text>{row.mapping}</Typography.Text>
        <Typography.Text type="secondary">{row.controls}</Typography.Text>
      </Space>
      <Space wrap>
        <Button disabled={busy} onClick={()=>act(async()=>{
          const result=await send({action:'preview',id:row.id});
          setPreview(row.name+' · 仅检查，不抓取。'+result.map(r=>r.label+' '+r.pending+' 行（可识别 '+r.total+' 个视频）').join(' / '));
        })}>检查</Button>
        {row.name!=='BILTHARD' && <Button disabled={busy} onClick={()=>act(async()=>{
          await send({action:row.enabled?'disable':'enable',id:row.id}); await load();
        })}>{row.enabled?'暂停':'启用'}</Button>}
      </Space>
    </List.Item>}/>
  </Card>;
}
