import React, { useEffect, useRef, useState } from 'react';
import { Alert, Button, Card, Checkbox, Collapse, Descriptions, Drawer, Empty, Form, Input, InputNumber, message, Modal, Popconfirm, Select, Space, Spin, Statistic, Table, Tabs, Tag, Upload } from 'antd';
import {
  CloudDownloadOutlined,
  CloudUploadOutlined,
  DeleteOutlined,
  DownloadOutlined,
  EditOutlined,
  PlusOutlined,
  ReloadOutlined,
  SettingOutlined,
  UploadOutlined
} from '@ant-design/icons';
import axios from 'axios';
import CampaignCreateModal from './CampaignCreateModal';
import TaskIntakeModal from './productTasks/TaskIntakeModal';
import TaskOutreachModal from './productTasks/TaskOutreachModal';
import { COOPERATION, REVIEW, dateText } from './productTasks/taskLabels';
import { COOPERATION_STAGE_OPTIONS } from './campaignKolStatus';

export const normalizeYoutubeSnapshot = (snapshot = {}) => ({
  ...snapshot,
  posts: snapshot.posts_30d,
  avg_views: snapshot.avg_views_30d,
  median_views: snapshot.median_views_30d,
  engagement_rate: snapshot.engagement_rate_30d
});

const { TextArea } = Input;

const cooperationStatusOptions = [
  { value: 'available', label: '可合作' },
  { value: 'do_not_contact', label: '全局不建议合作' }
];

const cooperationRiskOptions = [
  { value: 'historical_refusal', label: '历史拒绝合作' },
  { value: 'communication_risk', label: '沟通风险' },
  { value: 'price_mismatch', label: '报价不合适' },
  { value: 'brand_safety', label: '品牌安全风险' },
  { value: 'delivery_issue', label: '履约问题' },
  { value: 'other', label: '其他' }
];

const cooperationStatusLabel = (value) => (
  cooperationStatusOptions.find((item) => item.value === value)?.label || value || '可合作'
);

const cooperationRiskLabel = (value) => (
  cooperationRiskOptions.find((item) => item.value === value)?.label || value || '-'
);

const poolPlatformOptions = [
  { value: 'youtube', label: 'YouTube' },
  { value: 'instagram', label: 'Instagram' },
  { value: 'tiktok', label: 'TikTok' },
  { value: 'facebook', label: 'Facebook' },
  { value: 'x', label: 'X' }
];

const Customers = () => {
  const [kols, setKols] = useState([]);
  const [groups, setGroups] = useState([]);
  const [campaigns, setCampaigns] = useState([]);
  const [loading, setLoading] = useState(false);
  const [importing, setImporting] = useState(false);
  const [linkImportOpen, setLinkImportOpen] = useState(false);
  const [linkImportValue, setLinkImportValue] = useState('');
  const [pulling, setPulling] = useState(false);
  const [pushing, setPushing] = useState(false);
  const [initializingFields, setInitializingFields] = useState(false);
  const [modalVisible, setModalVisible] = useState(false);
  const [editingKol, setEditingKol] = useState(null);
  const [searchText, setSearchText] = useState('');
  const [selectedGroup, setSelectedGroup] = useState(null);
  const [selectedCooperationStatus, setSelectedCooperationStatus] = useState(null);
  const [selectedPlatform, setSelectedPlatform] = useState(null);
  const [selectedCountry, setSelectedCountry] = useState(null);
  const [recommendedCategories, setRecommendedCategories] = useState([]);
  const [recommendedSkus, setRecommendedSkus] = useState([]);
  const [matchAllSkus, setMatchAllSkus] = useState(false);
  const [recommendationOptions, setRecommendationOptions] = useState({ categories: [], skus: [] });
  const listRequest = useRef(0);
  const [filterOptions, setFilterOptions] = useState({ countries: [], platforms: [] });
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerKol, setDrawerKol] = useState(null);
  const [platformSnapshots, setPlatformSnapshots] = useState({});
  const [activeSnapshotPlatform, setActiveSnapshotPlatform] = useState('youtube');
  const [snapshotRefreshing, setSnapshotRefreshing] = useState(false);
  const [projectHistory, setProjectHistory] = useState([]);
  const [taskHistory, setTaskHistory] = useState([]);
  const [drawerLoading, setDrawerLoading] = useState(false);
  const [drawerError, setDrawerError] = useState('');
  const [addToProjectOpen, setAddToProjectOpen] = useState(false);
  const [targetCampaignId, setTargetCampaignId] = useState(null);
  const [projectCustomerIds, setProjectCustomerIds] = useState([]);
  const [addingToProject, setAddingToProject] = useState(false);
  const [poolPlatforms, setPoolPlatforms] = useState([]);
  const [addToPool, setAddToPool] = useState(false);
  const [projectStage, setProjectStage] = useState('pending_shipping');
  const [projectCooperationType, setProjectCooperationType] = useState(null);
  const [projectFee, setProjectFee] = useState(null);
  const [projectCurrency, setProjectCurrency] = useState(null);
  const [poolNotes, setPoolNotes] = useState('');
  const [poolCampaignProducts, setPoolCampaignProducts] = useState([]);
  const [selectedProductId, setSelectedProductId] = useState(null);
  const [loadingProjectProducts, setLoadingProjectProducts] = useState(false);
  const [productLoadError, setProductLoadError] = useState('');
  const [addProductOpen, setAddProductOpen] = useState(false);
  const [productLibrary, setProductLibrary] = useState([]);
  const [libraryProductId, setLibraryProductId] = useState(null);
  const [productEntryMode, setProductEntryMode] = useState('new');
  const [newProductName, setNewProductName] = useState('');
  const [newProductSku, setNewProductSku] = useState('');
  const [addingProduct, setAddingProduct] = useState(false);
  const productRequest = useRef(0);
  const [newProjectOpen, setNewProjectOpen] = useState(false);
  const drawerRequest = useRef(0);
  const [selectedRowKeys, setSelectedRowKeys] = useState([]);
  const [taskIntakeOpen, setTaskIntakeOpen] = useState(false);
  const [taskOutreachMode, setTaskOutreachMode] = useState(false);
  const [taskOutreach, setTaskOutreach] = useState(null);
  const [sourceTaskName, setSourceTaskName] = useState('');
  const [currentPageKolIds, setCurrentPageKolIds] = useState([]);
  const [form] = Form.useForm();

  useEffect(() => {
    const context = new URLSearchParams(window.location.search);
    const campaignId = Number(context.get('campaign_id'));
    const taskId = Number(context.get('task_id'));
    if (!campaignId || !taskId) return;
    let cancelled = false;
    axios.get(`/api/campaigns/${campaignId}/tasks`).then((res) => {
      if (cancelled) return;
      const task = (res.data.data || []).find((row) => row.id === taskId);
      if (!task) return;
      setSourceTaskName(task.name);
      setRecommendedSkus([...new Set((task.products || []).map((p) => p.sku).filter(Boolean))]);
      setMatchAllSkus(true);
    }).catch(() => message.warning('来源任务加载失败，可手动筛选后选择任务'));
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    fetchGroups();
    axios.get('/api/campaigns')
      .then((response) => setCampaigns(response.data.data || []))
      .catch(() => message.error('获取项目列表失败'));
    axios.get('/api/customers/filter-options')
      .then((response) => setFilterOptions(response.data.data || { countries: [], platforms: [] }))
      .catch(() => message.error('获取筛选选项失败'));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    fetchKols();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedGroup, selectedCooperationStatus, selectedPlatform, selectedCountry, recommendedCategories, recommendedSkus, matchAllSkus]);

  const fetchKols = async () => {
    const requestId = ++listRequest.current;
    setLoading(true);
    try {
      const params = {};
      if (searchText) params.search = searchText;
      if (selectedGroup) params.group_id = selectedGroup;
      if (selectedCooperationStatus) params.cooperation_status = selectedCooperationStatus;
      if (selectedPlatform) params.platform = selectedPlatform;
      if (selectedCountry) params.country_region = selectedCountry;
      if (recommendedCategories.length) params.recommended_category = recommendedCategories;
      if (recommendedSkus.length) params.recommended_sku = recommendedSkus;
      if (matchAllSkus) params.recommendation_match = 'all';
      const response = await axios.get('/api/customers', { params });
      if (requestId !== listRequest.current) return;
      const rows = response.data.data || [];
      setRecommendationOptions(response.data.recommendation_options || { categories: [], skus: [] });
      setKols(rows);
      setCurrentPageKolIds(rows.slice(0, 20).map((item) => item.id));
      setSelectedRowKeys([]);
    } catch (error) {
      if (requestId !== listRequest.current) return;
      message.error('获取 KOL 列表失败');
    } finally {
      if (requestId === listRequest.current) setLoading(false);
    }
  };

  const fetchGroups = async () => {
    try {
      const response = await axios.get('/api/groups');
      setGroups(response.data.data || []);
    } catch (error) {
      message.error('获取分组失败');
    }
  };

  const openDrawer = async (record) => {
    const requestId = ++drawerRequest.current;
    setDrawerOpen(true);
    setDrawerKol(record);
    const listedPlatforms = new Set((record.platform_accounts || []).map((item) => String(item.platform || '').toLowerCase()));
    setActiveSnapshotPlatform(
      record.youtube_url || listedPlatforms.has('youtube') ? 'youtube'
        : record.instagram_url || listedPlatforms.has('instagram') ? 'instagram'
          : record.tiktok_url || listedPlatforms.has('tiktok') ? 'tiktok' : 'youtube'
    );
    setProjectHistory([]);
    setTaskHistory([]);
    setDrawerError('');
    setDrawerLoading(true);
    try {
      const [detail, history, youtube, instagram, tiktok, taskRows] = await Promise.all([
        axios.get(`/api/customers/${record.id}`),
        axios.get(`/api/customers/${record.id}/project-history`),
        axios.get(`/api/customers/${record.id}/youtube-snapshot`),
        axios.get(`/api/customers/${record.id}/social-snapshot/instagram`),
        axios.get(`/api/customers/${record.id}/social-snapshot/tiktok`),
        axios.get(`/api/customers/${record.id}/product-tasks`)
      ]);
      if (requestId !== drawerRequest.current) return;
      setDrawerKol(detail.data.data);
      setProjectHistory(history.data.data || []);
      setTaskHistory(taskRows.data.data || []);
      const yt = youtube.data.data || {};
      setPlatformSnapshots({
        youtube: normalizeYoutubeSnapshot(yt),
        instagram: instagram.data.data || {},
        tiktok: tiktok.data.data || {}
      });
    } catch (error) {
      if (requestId === drawerRequest.current) setDrawerError('详情加载失败，请稍后重试');
    } finally {
      if (requestId === drawerRequest.current) setDrawerLoading(false);
    }
  };

  const closeDrawer = () => {
    drawerRequest.current += 1;
    setDrawerOpen(false);
  };

  const clearFilters = () => {
    setSearchText('');
    setSelectedGroup(null);
    setSelectedCooperationStatus(null);
    setSelectedPlatform(null);
    setSelectedCountry(null);
    setRecommendedCategories([]);
    setRecommendedSkus([]);
    setMatchAllSkus(false);
  };

  const openAddToProject = (ids, candidatePool = false) => {
    setAddToPool(candidatePool);
    setProjectCustomerIds(ids);
    setTargetCampaignId(null);
    setPoolPlatforms([]);
    setProjectStage('pending_shipping');
    setProjectCooperationType(null);
    setProjectFee(null);
    setProjectCurrency(null);
    setPoolNotes('');
    productRequest.current += 1;
    setPoolCampaignProducts([]);
    setSelectedProductId(null);
    setProductLoadError('');
    setLoadingProjectProducts(false);
    setAddToProjectOpen(true);
  };

  const handlePoolCampaignChange = async (campaignId) => {
    const requestId = ++productRequest.current;
    setTargetCampaignId(campaignId);
    setPoolCampaignProducts([]);
    setSelectedProductId(null);
    setProductLoadError('');
    setLoadingProjectProducts(Boolean(campaignId));
    if (!campaignId) return [];
    try {
      const res = await axios.get(`/api/campaigns/${campaignId}/products`);
      const products = (res.data.data || []).filter((item) => item.status !== 'archived' && item.product?.status !== 'archived');
      if (requestId !== productRequest.current) return [];
      setPoolCampaignProducts(products);
      return products;
    } catch (error) {
      if (requestId === productRequest.current) setProductLoadError('产品加载失败，请重新选择项目');
      return [];
    } finally {
      if (requestId === productRequest.current) setLoadingProjectProducts(false);
    }
  };

  const openAddProduct = async () => {
    if (!targetCampaignId) return;
    setLibraryProductId(null);
    setProductEntryMode('new');
    setNewProductName('');
    setNewProductSku('');
    setProductLibrary([]);
    setAddProductOpen(true);
    try {
      const response = await axios.get('/api/products');
      setProductLibrary((response.data.data || []).filter((item) => item.status !== 'archived'));
    } catch (error) {
      message.error('产品库加载失败，请重试');
    }
  };

  const attachProduct = async () => {
    if (productEntryMode === 'new' && !newProductName.trim()) return message.warning('请输入产品名称');
    if (productEntryMode === 'existing' && !libraryProductId) return message.warning('请选择产品');
    const campaignId = targetCampaignId;
    setAddingProduct(true);
    try {
      let productId = libraryProductId;
      if (productEntryMode === 'new') {
        const response = await axios.post('/api/products', {
          name: newProductName.trim(),
          sku: newProductSku.trim() || null,
          brand: campaigns.find((item) => item.id === campaignId)?.brand || ''
        });
        const product = response.data.data;
        if (!product?.id) throw new Error('创建产品失败，请重试');
        if (product.status === 'archived') {
          message.error('同名产品已归档，请在产品管理中恢复后再添加');
          return;
        }
        productId = product.id;
      }
      try {
        await axios.post(`/api/campaigns/${campaignId}/products`, { product_id: productId, role: 'secondary' });
      } catch (error) {
        if (error.response?.status !== 409 || error.response?.data?.error !== 'Product is already attached to this Campaign') throw error;
      }
      const products = await handlePoolCampaignChange(campaignId);
      const selected = products.find((item) => item.product_id === productId || item.product?.id === productId);
      setSelectedProductId(selected?.product_id || selected?.product?.id || null);
      setAddProductOpen(false);
      message.success('产品已添加到项目');
    } catch (error) {
      message.error(error.response?.data?.error || '添加产品失败');
    } finally {
      setAddingProduct(false);
    }
  };

  const addToProject = async (campaignId = targetCampaignId, productId = selectedProductId, products = poolCampaignProducts) => {
    if (!campaignId) {
      message.warning('请选择项目');
      return;
    }
    if (!productId || !products.some((item) => (item.product_id || item.product?.id) === productId)) {
      message.warning('请选择产品/SKU');
      return;
    }
    if (!addToPool && !projectCooperationType) return message.warning('请选择合作方式');
    if (!addToPool && projectCooperationType === 'paid_product' && projectFee != null && !projectCurrency) {
      return message.warning('填写合作金额时请选择币种');
    }
    setAddingToProject(true);
    try {
      const results = await Promise.all(projectCustomerIds.map((customerId) => (
        axios.post(`/api/customers/${customerId}/${addToPool ? 'candidate-pool' : 'projects'}`, {
          campaign_id: campaignId,
          product_id: productId,
          cooperation_platforms: poolPlatforms,
          ...(!addToPool ? {
            project_status: projectStage,
            cooperation_type: projectCooperationType,
            final_fee: projectCooperationType === 'paid_product' ? projectFee : null,
            currency: projectCooperationType === 'paid_product' ? projectCurrency : null
          } : {}),
          notes: poolNotes
        })
          .then((res) => res.data)
          .catch((error) => ({ success: false, error: error.response?.data?.error || error.message }))
      )));
      const created = results.filter((item) => item.success && !item.duplicate);
      const duplicates = results.filter((item) => item.success && item.duplicate);
      const failed = results.filter((item) => !item.success);
      const noProfile = results.filter((item) => item.success && item.warning);
      if (created.length) message.success(`已将 ${created.length} 个 KOL ${addToPool ? '加入候选池' : '加入项目'}`);
      if (duplicates.length) message.warning(`${duplicates.length} 个 KOL ${addToPool ? '已在此项目中' : '已在此项目合作区中'}`);
      const syncFailure = results.flatMap((item) => item.syncs || []).find((item) => !item.success);
      if (syncFailure) message.warning(`已加入项目，但飞书同步失败：${syncFailure.error || '请稍后重试同步'}`);
      if (noProfile.length) message.warning(noProfile[0].warning);
      if (failed.length) {
        message.error(failed[0].error || (addToPool ? '加入候选池失败' : '加入项目失败'));
      } else {
        setAddToProjectOpen(false);
        setSelectedRowKeys([]);
        await fetchKols();
        if (drawerOpen && drawerKol) await openDrawer(drawerKol);
      }
    } finally {
      setAddingToProject(false);
    }
  };

  const handleAdd = () => {
    setEditingKol(null);
    form.resetFields();
    form.setFieldsValue({ cooperation_status: 'available' });
    setModalVisible(true);
  };

  const handleEdit = (record) => {
    setEditingKol(record);
    form.setFieldsValue(record);
    setModalVisible(true);
  };

  const handleDelete = async (id) => {
    await axios.delete(`/api/customers/${id}`);
    message.success('删除成功');
    setSelectedRowKeys((keys) => keys.filter((key) => key !== id));
    fetchKols();
  };

  const handleBatchDelete = async () => {
    await axios.delete('/api/customers/batch', { data: { ids: selectedRowKeys } });
    message.success(`已删除 ${selectedRowKeys.length} 个 KOL`);
    setSelectedRowKeys([]);
    fetchKols();
  };

  const selectCurrentPage = () => {
    setSelectedRowKeys(currentPageKolIds);
  };

  const handleSubmit = async () => {
    const values = await form.validateFields();
    try {
      if (editingKol) {
        await axios.put(`/api/customers/${editingKol.id}`, values);
        message.success('更新成功');
      } else {
        await axios.post('/api/customers', values);
        message.success('创建成功');
      }
      setModalVisible(false);
      await fetchKols();
      if (drawerOpen && editingKol) await openDrawer(editingKol);
    } catch (error) {
      const detail = error.response?.data || {};
      const status = error.response?.status;
      if (status === 400 && detail.data?.existing_id) {
        const { existing_id, existing_name, existing_email } = detail.data;
        Modal.confirm({
          title: '该 KOL 已存在',
          content: `「${existing_name || existing_email || '同名记录'}」已在客户库中（ID: ${existing_id}）。要改为编辑这条已有记录吗？`,
          okText: '打开编辑',
          cancelText: '取消',
          onOk: async () => {
            const res = await axios.get(`/api/customers/${existing_id}`);
            const record = res.data.data || res.data;
            if (record) handleEdit(record);
          }
        });
        return;
      }
      message.error(detail.error || '保存失败');
    }
  };

  const handleDownloadTemplate = () => {
    window.location.href = '/api/customers/template/download';
  };

  const handleFeishuPull = async () => {
    setPulling(true);
    try {
      const response = await axios.post('/api/sync/feishu/pull');
      const result = response.data.data || {};
      const text = `从飞书导入完成：新增 ${result.created || 0}，更新 ${result.updated || 0}，跳过 ${result.skipped || 0}，失败 ${result.failed || 0}`;
      if (result.failed > 0) {
        message.warning(text);
      } else {
        message.success(text);
      }
      fetchKols();
    } catch (error) {
      message.warning(error.response?.data?.error || '从飞书导入失败，本地数据未变化');
    } finally {
      setPulling(false);
    }
  };

  const refreshPlatformSnapshot = async () => {
    if (!drawerKol) return;
    const platform = activeSnapshotPlatform;
    setSnapshotRefreshing(true);
    try {
      const base = platform === 'youtube' ? 'youtube-snapshot' : `social-snapshot/${platform}`;
      const refreshResponse = await axios.post(`/api/customers/${drawerKol.id}/${base}`);
      const [response, detail] = await Promise.all([
        axios.get(`/api/customers/${drawerKol.id}/${base}`),
        axios.get(`/api/customers/${drawerKol.id}`),
        fetchKols()
      ]);
      const raw = response.data.data || {};
      const snapshot = platform === 'youtube'
        ? normalizeYoutubeSnapshot(raw)
        : raw;
      setPlatformSnapshots((current) => ({ ...current, [platform]: snapshot }));
      setDrawerKol(detail.data.data);
      const label = ({ youtube: 'YouTube', instagram: 'Instagram', tiktok: 'TikTok' })[platform];
      const provider = refreshResponse.data?.data?.provider;
      const providerLabel = ({ google_official: 'Google Official', maton_gateway: 'Maton Gateway', scrapecreators: 'ScrapeCreators' })[provider];
      message.success(`${label}近10条视频数据已更新${providerLabel ? `（数据源：${providerLabel}）` : ''}`);
    } catch (error) {
      message.error(error.response?.data?.error || '平台数据抓取失败');
    } finally {
      setSnapshotRefreshing(false);
    }
  };

  const handleFeishuPush = async () => {
    setPushing(true);
    try {
      const response = await axios.post('/api/sync/feishu/push', {
        scope: 'kols',
        ids: selectedRowKeys
      });
      const result = response.data.data || {};
      const createdFields = result.field_summary?.created?.length || 0;
      const text = `同步到飞书完成：新建字段 ${createdFields}，KOL成功 ${result.success_count || 0}，失败 ${result.failed_count || 0}`;
      if (result.failed_count > 0) message.warning(text);
      else message.success(text);
      await fetchKols();
    } catch (error) {
      message.warning(error.response?.data?.error || '同步到飞书失败');
    } finally {
      setPushing(false);
    }
  };

  const handleEnsureFeishuFields = async () => {
    setInitializingFields(true);
    try {
      const response = await axios.post('/api/sync/feishu/ensure-kol-fields');
      const result = response.data.data || {};
      message.success(`飞书字段检查完成：新建 ${result.created?.length || 0}，已存在 ${result.existing?.length || 0}`);
    } catch (error) {
      message.warning(error.response?.data?.error || '飞书字段初始化失败');
    } finally {
      setInitializingFields(false);
    }
  };

  const handleImport = async (file) => {
    const formData = new FormData();
    formData.append('file', file);
    setImporting(true);

    try {
      const response = await axios.post('/api/customers/import', formData, {
        headers: { 'Content-Type': 'multipart/form-data' }
      });
      const result = response.data.data;
      message.success(response.data.message || '导入完成');
      if (result?.errors?.length) {
        Modal.warning({
          title: '部分行导入失败',
          width: 720,
          content: (
            <div style={{ maxHeight: 260, overflow: 'auto' }}>
              {result.errors.map((item) => <div key={item}>{item}</div>)}
            </div>
          )
        });
      }
      fetchKols();
      fetchGroups();
    } catch (error) {
      message.error(error.response?.data?.error || '导入失败');
    } finally {
      setImporting(false);
    }

    return false;
  };

  const handleLinkImport = async () => {
    const links = linkImportValue.split(/[\r\n,]+/).map((item) => item.trim()).filter(Boolean);
    if (!links.length) {
      message.warning('请至少粘贴一个 KOL 主页链接');
      return;
    }
    setImporting(true);
    try {
      const response = await axios.post('/api/customers/import-links', { links });
      const result = response.data.data;
      message.success(response.data.message || '导入完成');
      if (result?.errors?.length) {
        Modal.warning({
          title: '部分链接导入失败',
          width: 720,
          content: <div style={{ maxHeight: 260, overflow: 'auto' }}>{result.errors.map((item) => <div key={item}>{item}</div>)}</div>
        });
      }
      setLinkImportOpen(false);
      setLinkImportValue('');
      await Promise.all([fetchKols(), fetchGroups()]);
    } catch (error) {
      const detail = error.response?.data?.error || error.response?.data?.message;
      message.error(detail ? `链接导入失败：${detail}` : '链接导入失败，请检查服务是否已重启');
    } finally {
      setImporting(false);
    }
  };

  const accountLinks = (accounts = []) => accounts.length ? (
    <Space wrap size={[4, 4]}>{accounts.map((account, index) => (
      account.profile_url
        ? <a key={`${account.platform}-${account.id || index}`} href={account.profile_url} target="_blank" rel="noreferrer"><Tag color="blue">{account.platform}</Tag></a>
        : <Tag key={`${account.platform}-${index}`}>{account.platform}</Tag>
    ))}</Space>
  ) : '-';

  const platformLink = (url, followers) => {
    if (!url && !followers) return '-';
    return (
      <Space direction="vertical" size={2} align="start" style={{ width: '100%' }}>
        {url ? <a style={{ display: 'block' }} href={url} target="_blank" rel="noreferrer">主页</a> : <span>-</span>}
        {followers ? <span style={{ color: '#666', display: 'block', overflowWrap: 'anywhere' }}>{followers}</span> : null}
      </Space>
    );
  };

  const poolCampaign = campaigns.find((campaign) => campaign.id === targetCampaignId) || null;
  const poolHero = poolCampaignProducts.find((item) => (item.product_id || item.product?.id) === selectedProductId) || null;

  const columns = [
    {
      title: 'KOL',
      dataIndex: 'name',
      key: 'name',
      width: 180,
      fixed: 'left',
      render: (v, r) => (
        <Button type="link" style={{ padding: 0, height: 'auto', maxWidth: '100%', whiteSpace: 'normal', textAlign: 'left', overflowWrap: 'anywhere' }} onClick={() => openDrawer(r)}>
          {v}
        </Button>
      )
    },
    { title: '平台账号', dataIndex: 'platform_accounts', key: 'platform_accounts', width: 220, render: accountLinks },
    { title: '国家地区', dataIndex: 'country_region', key: 'country_region', width: 120, render: (v) => v || '-' },
    { title: '默认报价', key: 'price', width: 150, render: (_, r) => r.video_price || r.price_rmb || '-' },
    {
      title: '合作状态',
      key: 'cooperation_status',
      width: 170,
      render: (_, r) => (
        r.cooperation_status === 'do_not_contact'
          ? <Tag color="red">全局不建议合作</Tag>
          : <Tag color="green">{cooperationStatusLabel(r.cooperation_status)}</Tag>
      )
    },
    { title: '风险', dataIndex: 'cooperation_risk_category', key: 'cooperation_risk_category', width: 140, render: (v) => cooperationRiskLabel(v) },
    { title: '最近项目', key: 'latest_project', width: 180, render: (_, r) => r.latest_project_name || '-' },
    { title: '备注', dataIndex: 'notes', key: 'notes', width: 220, ellipsis: true, render: (v) => v || '-' },
    {
      title: '操作',
      key: 'action',
      width: 150,
      fixed: 'right',
      render: (_, record) => (
        <Space direction="vertical" size={0} align="start">
          <Button type="link" onClick={() => openDrawer(record)}>查看</Button>
          <Button type="link" onClick={() => openAddToProject([record.id], true)}>加入候选池</Button>
          <Button type="link" onClick={() => openAddToProject([record.id])}>加入项目</Button>
          <Button type="link" icon={<EditOutlined />} onClick={() => handleEdit(record)}>编辑</Button>
          <Popconfirm title="确定删除这个 KOL？" onConfirm={() => handleDelete(record.id)}>
            <Button type="link" danger icon={<DeleteOutlined />}>删除</Button>
          </Popconfirm>
        </Space>
      )
    }
  ];

  const decisionLabel = (value) => ({ pending: '待审核', approved: '已通过', rejected: '不通过' })[value] || value || '-';
  const identityLabel = (value) => ({
    new: '新 KOL', new_kol: '新 KOL',
    existing: '已有 KOL · 新产品匹配', known_kol_new_product_fit: '已有 KOL · 新产品匹配',
    existing_product_fit_updated: '已有匹配 · 证据已更新', unresolved: '待识别'
  })[value] || value || '-';
  const syncLabel = (value) => ({ synced: '已同步', sync_pending: '待同步', sync_failed: '同步失败' })[value] || '待同步';
  const syncColor = (value) => ({ synced: 'green', sync_failed: 'red', sync_pending: 'orange' })[value] || 'orange';
  const kolColumns = [
    columns[0],
    { title: '邮箱', dataIndex: 'email', key: 'email', width: 210, render: (value) => value || '-' },
    { title: '国家/地区', dataIndex: 'country_region', key: 'country_region', width: 110, render: (value) => value || '-' },
    { title: '内容类目', dataIndex: 'content_category', key: 'content_category', width: 150, render: (value) => value || '-' },
    { title: '推荐品类', key: 'recommended_categories', width: 170, render: (_, record) => {
      const values = [...new Set((record.product_recommendations || []).map((fit) => fit.category).filter(Boolean))];
      return values.length ? <Space wrap>{values.map((value) => <Tag key={value}>{value}</Tag>)}</Space> : '-';
    } },
    { title: '推荐 SKU', key: 'recommended_skus', width: 220, render: (_, record) => {
      const values = [...new Set((record.product_recommendations || []).map((fit) => fit.sku).filter(Boolean))];
      return values.length ? <Space wrap>{values.map((value) => <Tag key={value} color="blue">{value}</Tag>)}</Space> : '-';
    } },
    { title: 'YouTube', key: 'youtube', width: 130, render: (_, record) => platformLink(record.youtube_url, record.youtube_followers) },
    { title: 'Instagram', key: 'instagram', width: 130, render: (_, record) => platformLink(record.instagram_url, record.instagram_followers) },
    { title: 'TikTok', key: 'tiktok', width: 130, render: (_, record) => platformLink(record.tiktok_url, record.tiktok_followers) },
    { title: '合作状态', key: 'cooperation_status', width: 125, render: (_, record) => record.cooperation_status === 'do_not_contact' ? <Tag color="red">不建议合作</Tag> : <Tag color="green">可合作</Tag> },
    { title: '识别状态', dataIndex: 'identity_status', key: 'identity_status', width: 180, render: (value) => identityLabel(value) },
    { title: '进行中项目数', dataIndex: 'active_project_count', key: 'active_project_count', width: 125, align: 'right', render: (value) => value || 0 },
    { title: '进行中项目及进度', dataIndex: 'active_project_summary', key: 'active_project_summary', width: 300, ellipsis: true, render: (value) => value || '-' },
    { title: '最近项目更新时间', dataIndex: 'latest_project_updated_at', key: 'latest_project_updated_at', width: 170, render: (value) => value || '-' },
    { title: '历史合作次数', dataIndex: 'historical_cooperation_count', key: 'historical_cooperation_count', width: 125, align: 'right', render: (value) => value || 0 },
    { title: '历史合作 SKU', dataIndex: 'historical_cooperation_skus', key: 'historical_cooperation_skus', width: 190, render: (values = []) => values.length ? <Space wrap size={[4, 4]}>{values.map((value) => <Tag key={value}>{value}</Tag>)}</Space> : '-' },
    { title: '最近合作项目', dataIndex: 'latest_cooperation_project', key: 'latest_cooperation_project', width: 170, render: (value) => value || '-' },
    { title: '开发人', dataIndex: 'developer', key: 'developer', width: 110, render: (value) => value || '-' },
    { title: '飞书同步', dataIndex: 'sync_status', key: 'sync_status', width: 110, render: (value) => <Tag color={syncColor(value)}>{syncLabel(value)}</Tag> },
    columns[columns.length - 1]
  ];

  const snapshotPlatformLabels = { youtube: 'YouTube', instagram: 'Instagram', tiktok: 'TikTok' };
  const activeSnapshot = platformSnapshots[activeSnapshotPlatform] || {};
  const snapshotScope = {
    youtube: '最近发布的10条YouTube长视频，不含Shorts和直播',
    instagram: '最近发布的10条Instagram Reels；平均/中位曝光仅统计数据源返回公开播放量的作品，不含Facebook联合播放',
    tiktok: '最近发布的10条TikTok公开视频，不含图文内容'
  }[activeSnapshotPlatform];
  const snapshotAccounts = new Set((drawerKol?.platform_accounts || []).map((item) => String(item.platform || '').toLowerCase()));
  for (const platform of ['youtube', 'instagram', 'tiktok']) {
    if (drawerKol?.[platform + '_url']) snapshotAccounts.add(platform);
  }

  return (
    <div>
      <div className="page-header">
        <h1 className="page-title">KOL 管理</h1>
        <p className="page-subtitle">已通过审核的 KOL 会沉淀到这里，并可同步到飞书 KOL总表。</p>
      </div>

      <Card className="content-card" style={{ marginBottom: 16 }}>
        <Space size="large" wrap style={{ marginBottom: selectedRowKeys.length ? 16 : 0 }}>
          <Statistic title="总 KOL" value={kols.length} />
          <Statistic title="可合作" value={kols.filter((item) => item.cooperation_status !== 'do_not_contact').length} />
          <Statistic title="不建议合作" value={kols.filter((item) => item.cooperation_status === 'do_not_contact').length} />
          <Statistic title="已选" value={selectedRowKeys.length} />
        </Space>
        <Space wrap>
          <Input.Search
            allowClear
            placeholder="搜索 KOL、联系人、邮箱、平台链接"
            value={searchText}
            onChange={(event) => setSearchText(event.target.value)}
            onSearch={fetchKols}
            style={{ width: 300 }}
          />
          <Select
            allowClear
            placeholder="选择分组"
            value={selectedGroup}
            onChange={setSelectedGroup}
            style={{ width: 180 }}
            options={groups.map((item) => ({ value: item.id, label: item.name }))}
          />
          <Select
            allowClear
            placeholder="合作状态"
            value={selectedCooperationStatus}
            onChange={setSelectedCooperationStatus}
            style={{ width: 190 }}
            options={cooperationStatusOptions}
          />
          <Select allowClear placeholder="合作平台" value={selectedPlatform} onChange={setSelectedPlatform}
            style={{ width: 140 }} options={filterOptions.platforms.map((value) => ({ value, label: value }))} />
          <Select allowClear showSearch placeholder="国家地区" value={selectedCountry} onChange={setSelectedCountry}
            style={{ width: 160 }} options={filterOptions.countries.map((value) => ({ value, label: value }))} />
          <Button onClick={clearFilters}>清空筛选</Button>
          <Select mode="multiple" allowClear showSearch aria-label="推荐品类" placeholder="推荐品类"
            style={{ minWidth: 200 }} value={recommendedCategories}
            onChange={(values) => { setRecommendedCategories(values); setRecommendedSkus([]); }}
            options={recommendationOptions.categories.map(({ value, count }) => ({ value, label: `${value}（${count}人）` }))} />
          <Select mode="multiple" allowClear showSearch aria-label="推荐 SKU" placeholder="推荐 SKU"
            style={{ minWidth: 240 }} value={recommendedSkus} onChange={setRecommendedSkus}
            options={recommendationOptions.skus.map(({ value, count }) => ({ value, label: `${value}（${count}人）` }))} />
          <Checkbox checked={matchAllSkus} onChange={(event) => setMatchAllSkus(event.target.checked)}>匹配全部所选 SKU</Checkbox>
          <span style={{ color: '#666' }}>推荐人数按当前基础筛选去重统计；历史合作单独展示</span>
          <Button icon={<ReloadOutlined />} onClick={fetchKols}>刷新</Button>
          <Button type="primary" icon={<UploadOutlined />} onClick={() => setLinkImportOpen(true)}>粘贴链接导入</Button>
          <Button icon={<DownloadOutlined />} onClick={handleDownloadTemplate}>下载模板</Button>
          <Upload accept=".xlsx,.xls,.csv" showUploadList={false} beforeUpload={handleImport}>
            <Button icon={<UploadOutlined />} loading={importing}>批量导入</Button>
          </Upload>
          <Button icon={<CloudDownloadOutlined />} loading={pulling} onClick={handleFeishuPull}>从飞书导入</Button>
          <Button icon={<SettingOutlined />} loading={initializingFields} onClick={handleEnsureFeishuFields}>检查/初始化飞书字段</Button>
          <Button icon={<CloudUploadOutlined />} loading={pushing} onClick={handleFeishuPush}>
            {selectedRowKeys.length ? `同步选中 ${selectedRowKeys.length} 个到飞书` : '同步待处理到飞书'}
          </Button>
          <Button type="primary" icon={<PlusOutlined />} onClick={handleAdd}>新增 KOL</Button>
        </Space>
      </Card>

      <Modal
        title="粘贴 KOL 主页链接"
        open={linkImportOpen}
        onOk={handleLinkImport}
        onCancel={() => setLinkImportOpen(false)}
        okText="开始导入"
        cancelText="取消"
        confirmLoading={importing}
      >
        <Alert
          type="info"
          showIcon
          message="系统会自动识别平台和 KOL 名称"
          description="支持 YouTube、Instagram、TikTok 主页链接；每行一个，也可以用逗号分隔。重复链接会更新已有 KOL。"
          style={{ marginBottom: 16 }}
        />
        <TextArea
          rows={9}
          value={linkImportValue}
          onChange={(event) => setLinkImportValue(event.target.value)}
          placeholder={'https://www.youtube.com/@creator\nhttps://www.instagram.com/creator/\nhttps://www.tiktok.com/@creator'}
        />
      </Modal>

      {sourceTaskName && <Alert type="info" showIcon style={{ marginBottom: 16 }} message={`正在为「${sourceTaskName}」选人，已预设产品筛选，可自行调整。`} />}
      <TaskIntakeModal open={taskIntakeOpen} outreach={taskOutreachMode} onClose={() => setTaskIntakeOpen(false)}
        customers={kols.filter((kol) => selectedRowKeys.includes(kol.id))} campaigns={campaigns} onSaved={(campaignId, rows) => {
          if (taskOutreachMode) setTaskOutreach({ campaignId, memberIds: [...new Set(rows.map((row) => row.id))] });
          fetchKols();
        }} />
      <TaskOutreachModal open={!!taskOutreach} onClose={() => setTaskOutreach(null)} campaignId={taskOutreach?.campaignId}
        memberIds={taskOutreach?.memberIds || []} onSent={fetchKols} />
      {selectedRowKeys.length > 0 && <Card className="content-card" style={{ marginBottom: 16 }}>
        <Space wrap>
          <span>已选 {selectedRowKeys.length} 个 KOL</span>
          <Button type="primary" onClick={() => { setTaskOutreachMode(false); setTaskIntakeOpen(true); }}>按产品任务加入候选池</Button>
          <Button onClick={() => { setTaskOutreachMode(true); setTaskIntakeOpen(true); }}>按任务发开发信</Button>
          <Button onClick={selectCurrentPage} disabled={!currentPageKolIds.length}>全选当前页</Button>
          <Button onClick={() => setSelectedRowKeys([])} disabled={!selectedRowKeys.length}>清空选择</Button>
          <Button type="default" icon={<PlusOutlined />} onClick={() => openAddToProject(selectedRowKeys, true)}>加入候选池</Button>
          <Button type="primary" icon={<PlusOutlined />} onClick={() => openAddToProject(selectedRowKeys)}>加入项目</Button>
          <Popconfirm
            title={`确定删除选中的 ${selectedRowKeys.length} 个 KOL？`}
            description="删除后会同时移除这些 KOL 在项目 KOL 子表里的关联。"
            onConfirm={handleBatchDelete}
            disabled={!selectedRowKeys.length}
          >
            <Button danger icon={<DeleteOutlined />} disabled={!selectedRowKeys.length}>批量删除</Button>
          </Popconfirm>
        </Space>
      </Card>}

      <Card className="content-card">
        <Table
          columns={kolColumns}
          dataSource={kols}
          rowKey="id"
          loading={loading}
          rowSelection={{
            selectedRowKeys,
            onChange: setSelectedRowKeys,
            preserveSelectedRowKeys: true
          }}
          onChange={(_, __, ___, extra) => {
            setCurrentPageKolIds((extra.currentDataSource || []).map((item) => item.id));
          }}
          scroll={{ x: 2500 }}
          pagination={{ defaultPageSize: 20, showSizeChanger: true }}
        />
      </Card>

      <Drawer title={drawerKol?.name || 'KOL 详情'} width={720} open={drawerOpen} onClose={closeDrawer}
        extra={drawerKol && <Space>
          <Button icon={<ReloadOutlined />} loading={snapshotRefreshing} onClick={refreshPlatformSnapshot}
            disabled={!snapshotAccounts.has(activeSnapshotPlatform)}>
            抓取{snapshotPlatformLabels[activeSnapshotPlatform]}
          </Button>
          <Button type="default" icon={<PlusOutlined />} onClick={() => openAddToProject([drawerKol.id], true)}>加入候选池</Button>
          <Button type="primary" icon={<PlusOutlined />} onClick={() => openAddToProject([drawerKol.id])}>加入项目</Button>
          <Button icon={<EditOutlined />} onClick={() => handleEdit(drawerKol)}>编辑基本资料</Button>
        </Space>}>
        {drawerLoading ? <Spin /> : drawerError ? <Alert type="error" message={drawerError} /> : drawerKol && (
          <Space direction="vertical" size="large" style={{ width: '100%' }}>
            <Descriptions bordered column={2} size="small">
              <Descriptions.Item label="国家地区">{drawerKol.country_region || '-'}</Descriptions.Item>
              <Descriptions.Item label="分组">{drawerKol.group_name || '-'}</Descriptions.Item>
              <Descriptions.Item label="Email">{drawerKol.email || '-'}</Descriptions.Item>
              <Descriptions.Item label="电话">{drawerKol.phone || '-'}</Descriptions.Item>
              <Descriptions.Item label="默认报价">{drawerKol.video_price || drawerKol.price_rmb || '-'}</Descriptions.Item>
              <Descriptions.Item label="合作状态">{cooperationStatusLabel(drawerKol.cooperation_status)}</Descriptions.Item>
              <Descriptions.Item label="风险">{cooperationRiskLabel(drawerKol.cooperation_risk_category)}</Descriptions.Item>
              <Descriptions.Item label="合作平台">{drawerKol.covered_platforms?.join('、') || '-'}</Descriptions.Item>
              <Descriptions.Item label="平台账号名">{drawerKol.primary_account_name || '-'}</Descriptions.Item>
              <Descriptions.Item label="备注">{drawerKol.notes || '-'}</Descriptions.Item>
            </Descriptions>
            <div><h3>平台账号</h3>{accountLinks(drawerKol.platform_accounts)}</div>
            <div>
              <h3>平台内容表现</h3>
              <Tabs activeKey={activeSnapshotPlatform} onChange={setActiveSnapshotPlatform}
                items={['youtube', 'instagram', 'tiktok'].map((platform) => ({
                  key: platform,
                  label: snapshotPlatformLabels[platform],
                  disabled: !snapshotAccounts.has(platform)
                }))} />
              {!snapshotAccounts.has(activeSnapshotPlatform) ? <Empty description={`未填写${snapshotPlatformLabels[activeSnapshotPlatform]}主页`} /> : <>
              <h3>{snapshotPlatformLabels[activeSnapshotPlatform]}内容快照（近10条）</h3>
              <Descriptions bordered column={2} size="small">
                <Descriptions.Item label="作品数">{activeSnapshot.posts ?? '-'}</Descriptions.Item>
                <Descriptions.Item label="平均曝光">{activeSnapshot.avg_views ?? '-'}</Descriptions.Item>
                <Descriptions.Item label="中位曝光">{activeSnapshot.median_views ?? '-'}</Descriptions.Item>
                <Descriptions.Item label="互动率">{activeSnapshot.engagement_rate != null ? `${(Number(activeSnapshot.engagement_rate) * 100).toFixed(2)}%` : '-'}</Descriptions.Item>
                <Descriptions.Item label="更新时间">{activeSnapshot.updated_at || '-'}</Descriptions.Item>
                <Descriptions.Item label="抓取状态">{activeSnapshot.status || '待抓取'}</Descriptions.Item>
                <Descriptions.Item label="失败原因" span={2}>{activeSnapshot.error || '-'}</Descriptions.Item>
                <Descriptions.Item label="数据口径" span={2}>{snapshotScope}</Descriptions.Item>
              </Descriptions>
              <Collapse ghost items={[{
                key: 'details',
                label: `查看${activeSnapshot.videos?.length || 0}条内容明细`,
                children: <Table size="small" pagination={false} rowKey={(row) => row.youtube_video_id || row.platform_video_id} dataSource={activeSnapshot.videos || []} columns={[
                { title: '视频', dataIndex: 'title', render: (value, row) => <a href={row.video_url} target="_blank" rel="noreferrer">{value || row.youtube_video_id || row.platform_video_id}</a> },
                { title: '发布时间', dataIndex: 'published_at', width: 170 },
                { title: '播放', dataIndex: 'play_count', width: 100, render: (value) => value ?? '-' },
                { title: '点赞', dataIndex: 'like_count', width: 90 },
                { title: '评论', dataIndex: 'comment_count', width: 90 }
                ]} />
              }]} />
              </>}
            </div>
            <div>
              <h3>项目进度汇总</h3>
              <Descriptions bordered column={2} size="small">
                <Descriptions.Item label="进行中项目数">{drawerKol.active_project_count || 0}</Descriptions.Item>
                <Descriptions.Item label="最近更新时间">{drawerKol.latest_project_updated_at || '-'}</Descriptions.Item>
                <Descriptions.Item label="进行中项目及进度" span={2}>{drawerKol.active_project_summary || '-'}</Descriptions.Item>
              </Descriptions>
            </div>
            <div>
              <h3>SKU 匹配</h3>
              {(drawerKol.product_recommendations || []).length > 0 && <Table
                size="small" pagination={false}
                rowKey={(row) => `${row.campaign_product_id}-${row.fit_id}`}
                dataSource={drawerKol.product_recommendations}
                columns={[
                  { title: '推荐 SKU', dataIndex: 'sku', render: (value) => value || '-' },
                  { title: '推荐品类', dataIndex: 'category', render: (value) => value || '-' },
                  { title: '匹配分', dataIndex: 'score', render: (value) => value ?? '-' },
                  { title: '确认', dataIndex: 'decision', render: decisionLabel },
                  { title: '推荐依据', dataIndex: 'evidence_summary', render: (value) => value || '-' },
                  { title: '证据', dataIndex: 'evidence_url', render: (value) => value ? <a href={value} target="_blank" rel="noreferrer">查看视频</a> : '-' }
                ]}
              />}
              <Descriptions bordered column={2} size="small">
                <Descriptions.Item label="匹配SKU">{drawerKol.current_target_sku || '-'}</Descriptions.Item>
                <Descriptions.Item label="SKU匹配分">{drawerKol.current_fit_score ?? '-'}</Descriptions.Item>
                <Descriptions.Item label="SKU匹配确认">{decisionLabel(drawerKol.current_fit_decision)}</Descriptions.Item>
                <Descriptions.Item label="识别状态">{identityLabel(drawerKol.identity_status)}</Descriptions.Item>
                <Descriptions.Item label="SKU匹配理由" span={2}>{drawerKol.current_fit_reason || '-'}</Descriptions.Item>
                <Descriptions.Item label="视频证据" span={2}>
                  {drawerKol.current_evidence_url ? <a href={drawerKol.current_evidence_url} target="_blank" rel="noreferrer">查看视频证据</a> : '-'}
                </Descriptions.Item>
              </Descriptions>
            </div>
            <div>
              <h3>历史合作汇总</h3>
              <Descriptions bordered column={2} size="small">
                <Descriptions.Item label="历史合作次数">{drawerKol.historical_cooperation_count || 0}</Descriptions.Item>
                <Descriptions.Item label="最近合作项目">{drawerKol.latest_cooperation_project || '-'}</Descriptions.Item>
                <Descriptions.Item label="历史合作 SKU" span={2}>
                  {drawerKol.historical_cooperation_skus?.length
                    ? <Space wrap>{drawerKol.historical_cooperation_skus.map((sku) => <Tag key={sku}>{sku}</Tag>)}</Space>
                    : '-'}
                </Descriptions.Item>
                <Descriptions.Item label="最近合作评价" span={2}>{drawerKol.latest_cooperation_review || '-'}</Descriptions.Item>
              </Descriptions>
            </div>
            <div>
              <h3>产品任务与合作进度</h3>
              <Table size="small" rowKey="id" pagination={false} dataSource={taskHistory} columns={[
                { title: '项目', dataIndex: 'campaign_name', render: (value, row) => <a href={`/campaigns/${row.campaign_id}`}>{value}</a> },
                { title: '任务', dataIndex: 'task_name' },
                { title: '审核', dataIndex: 'review_status', render: (value) => REVIEW[value] || value },
                { title: '合作', dataIndex: 'cooperation_status', render: (value) => COOPERATION[value] || value },
                { title: '承诺发布', dataIndex: 'agreed_publish_at', render: dateText }
              ]} />
              <h3>项目历史</h3>
              {projectHistory.length ? <Table size="small" rowKey="id" pagination={false} dataSource={projectHistory}
                columns={[
                  { title: '项目', dataIndex: 'campaign_name' },
                  { title: '状态', dataIndex: 'project_status' },
                  { title: '项目报价', dataIndex: 'quoted_fee' },
                  { title: '最终费用', dataIndex: 'final_fee' },
                  { title: '跟进人', dataIndex: 'owner' },
                  { title: '证据', dataIndex: 'best_evidence_url', render: (v) => v ? <a href={v} target="_blank" rel="noreferrer">查看</a> : '-' },
                  { title: '备注', dataIndex: 'project_notes', ellipsis: true }
                ]} /> : <Empty description="暂无项目历史" />}
            </div>
          </Space>
        )}
      </Drawer>

      <Modal
        title={`${addToPool ? '加入候选池' : '加入项目'}（${projectCustomerIds.length} 个 KOL）`}
        open={addToProjectOpen}
        onCancel={() => setAddToProjectOpen(false)}
        onOk={() => addToProject()}
        confirmLoading={addingToProject}
        okButtonProps={{ disabled: loadingProjectProducts || !selectedProductId || Boolean(productLoadError) }}
        okText={addToPool ? '加入候选池' : '加入项目'}
      >
        <Space direction="vertical" size="middle" style={{ width: '100%' }}>
          <div>
            <div style={{ marginBottom: 4 }}>项目（必选）</div>
            <Select
              showSearch
              optionFilterProp="label"
              placeholder="请选择项目"
              value={targetCampaignId}
              onChange={handlePoolCampaignChange}
              style={{ width: '100%' }}
              options={campaigns.map((campaign) => ({ value: campaign.id, label: campaign.name }))}
            />
          </div>
          {targetCampaignId && <div>
            <div style={{ marginBottom: 4 }}>产品/SKU（必选）</div>
            <Select
              showSearch
              optionFilterProp="label"
              placeholder="请选择产品/SKU"
              value={selectedProductId}
              onChange={setSelectedProductId}
              loading={loadingProjectProducts}
              disabled={loadingProjectProducts}
              style={{ width: '100%' }}
              options={poolCampaignProducts.map((item) => ({ value: item.product_id || item.product?.id, label: `${item.product?.sku || '-'} | ${item.product?.name || '-'}` }))}
              notFoundContent={productLoadError || '项目暂无产品，请先添加产品'}
            />
            {productLoadError && <div style={{ color: '#ff4d4f' }}>{productLoadError}</div>}
            <Button type="link" icon={<PlusOutlined />} style={{ paddingLeft: 0 }} onClick={openAddProduct} disabled={loadingProjectProducts}>添加产品</Button>
          </div>}
          {targetCampaignId && (
            <Descriptions size="small" column={3} bordered>
              <Descriptions.Item label="SKU">{poolHero?.product?.sku || '-'}</Descriptions.Item>
              <Descriptions.Item label="产品名称">{poolHero?.product?.name || '-'}</Descriptions.Item>
              <Descriptions.Item label="项目周期">{poolCampaign?.period || '-'}</Descriptions.Item>
            </Descriptions>
          )}
          {!addToPool && <div>
            <div style={{ marginBottom: 4 }}>合作阶段（必选）</div>
            <Select value={projectStage} onChange={setProjectStage} options={COOPERATION_STAGE_OPTIONS} style={{ width: '100%' }} />
          </div>}
          {!addToPool && <div>
            <div style={{ marginBottom: 4 }}>合作方式（必选）</div>
            <Select aria-label="合作方式" placeholder="请选择合作方式" value={projectCooperationType}
              onChange={(value) => { setProjectCooperationType(value); setProjectFee(null); setProjectCurrency(null); }}
              options={[{ value: 'product_exchange', label: '置换' }, { value: 'paid_product', label: '付费' }]}
              style={{ width: '100%' }} />
          </div>}
          {!addToPool && projectCooperationType === 'paid_product' && <div>
            <div style={{ marginBottom: 4 }}>合作金额与币种（可选，每位 KOL）</div>
            <Space>
              <InputNumber aria-label="合作金额" placeholder="合作金额" min={0} max={999999999999.99} precision={2} value={projectFee} onChange={setProjectFee} />
              <Select aria-label="合作币种" placeholder="币种" allowClear value={projectCurrency} onChange={setProjectCurrency}
                style={{ width: 110 }} options={['USD', 'CNY', 'EUR', 'GBP', 'CAD', 'AUD', 'JPY'].map((value) => ({ value, label: value }))} />
            </Space>
          </div>}
          <div>
            <div style={{ marginBottom: 4 }}>合作平台（可选）</div>
            <Select
              mode="multiple"
              allowClear
              placeholder="可多选"
              value={poolPlatforms}
              onChange={setPoolPlatforms}
              style={{ width: '100%' }}
              options={poolPlatformOptions}
            />
          </div>
          <div>
            <div style={{ marginBottom: 4 }}>备注（可选）</div>
            <TextArea
              rows={3}
              value={poolNotes}
              onChange={(event) => setPoolNotes(event.target.value)}
              placeholder="例如：适合拖拉机及农场设备内容"
            />
          </div>
        </Space>
        <Button type="link" icon={<PlusOutlined />} style={{ paddingLeft: 0, marginTop: 8 }} onClick={() => setNewProjectOpen(true)}>
          新建项目
        </Button>
      </Modal>

      <Modal title="添加产品到项目" open={addProductOpen} onCancel={() => setAddProductOpen(false)} onOk={attachProduct} confirmLoading={addingProduct} okText="添加产品">
        <Tabs activeKey={productEntryMode} onChange={setProductEntryMode} items={[
          { key: 'new', label: '输入新产品', children: <Space direction="vertical" size="middle" style={{ width: '100%' }}>
            <div><div style={{ marginBottom: 4 }}>产品名称（必填）</div><Input aria-label="产品名称" placeholder="请输入产品名称" value={newProductName} onChange={(event) => setNewProductName(event.target.value)} /></div>
            <div><div style={{ marginBottom: 4 }}>SKU（可选）</div><Input aria-label="产品SKU" placeholder="如有 SKU 可填写" value={newProductSku} onChange={(event) => setNewProductSku(event.target.value)} /></div>
          </Space> },
          { key: 'existing', label: '选择已有产品', children: <Select showSearch optionFilterProp="label" placeholder="从产品库选择产品" value={libraryProductId} onChange={setLibraryProductId} style={{ width: '100%' }}
            options={productLibrary.filter((product) => !poolCampaignProducts.some((item) => (item.product_id || item.product?.id) === product.id)).map((product) => ({ value: product.id, label: `${product.sku || '-'} | ${product.name}` }))} /> }
        ]} />
      </Modal>

      <CampaignCreateModal
        open={newProjectOpen}
        onCancel={() => setNewProjectOpen(false)}
        createAndContinue
        continueLabel={addToPool ? '创建并加入候选池' : '创建并加入项目'}
        onCreated={async (created) => {
          setCampaigns((items) => (
            items.some((item) => item.id === created.id) ? items : [...items, created]
          ));
          setTargetCampaignId(created.id);
          setNewProjectOpen(false);
          await handlePoolCampaignChange(created.id);
          message.info('请选择本次加入的产品/SKU后提交');
        }}
      />

      <Modal
        title={editingKol ? '编辑 KOL' : '新增 KOL'}
        open={modalVisible}
        onCancel={() => setModalVisible(false)}
        onOk={handleSubmit}
        width={820}
      >
        <Form form={form} layout="vertical">
          <Form.Item label="KOL" name="name" rules={[{ required: true, message: '请输入 KOL 名称' }]}>
            <Input />
          </Form.Item>
          <Form.Item label="联系人" name="contact_name">
            <Input />
          </Form.Item>
          <Form.Item label="YouTube" name="youtube_url">
            <Input />
          </Form.Item>
          <Form.Item label="YouTube粉丝量" name="youtube_followers">
            <Input />
          </Form.Item>
          <Form.Item label="Instagram" name="instagram_url">
            <Input />
          </Form.Item>
          <Form.Item label="Instagram 粉丝量" name="instagram_followers">
            <Input />
          </Form.Item>
          <Form.Item label="TikTok" name="tiktok_url">
            <Input />
          </Form.Item>
          <Form.Item label="TikTok 粉丝量" name="tiktok_followers">
            <Input />
          </Form.Item>
          <Form.Item label="Email" name="email">
            <Input />
          </Form.Item>
          <Form.Item label="电话" name="phone">
            <Input />
          </Form.Item>
          <Form.Item label="国家地区" name="country_region">
            <Input />
          </Form.Item>
          <Form.Item label="视频价格" name="video_price">
            <Input />
          </Form.Item>
          <Form.Item label="汇率" name="exchange_rate">
            <Input />
          </Form.Item>
          <Form.Item label="价格（RMB）" name="price_rmb">
            <Input />
          </Form.Item>
          <Form.Item label="评分" name="rating">
            <Input />
          </Form.Item>
          <Form.Item label="合作状态" name="cooperation_status">
            <Select options={cooperationStatusOptions} />
          </Form.Item>
          <Form.Item label="不建议合作类型" name="cooperation_risk_category">
            <Select allowClear options={cooperationRiskOptions} />
          </Form.Item>
          <Form.Item
            label="不建议合作原因"
            name="cooperation_risk_reason"
            rules={[({ getFieldValue }) => ({
              validator(_, value) {
                if (getFieldValue('cooperation_status') !== 'do_not_contact' || value) return Promise.resolve();
                return Promise.reject(new Error('标记全局不建议合作时必须填写原因'));
              }
            })]}
          >
            <TextArea rows={3} />
          </Form.Item>
          <Form.Item label="分组" name="group_id">
            <Select allowClear options={groups.map((item) => ({ value: item.id, label: item.name }))} />
          </Form.Item>
          <Form.Item label="备注" name="notes">
            <TextArea rows={4} />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  );
};

export default Customers;
