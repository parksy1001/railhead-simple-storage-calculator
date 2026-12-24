import { useState, useEffect, useMemo, useRef } from 'react';
import {
  RECORDER_MODEL,
  CAMERA_MODEL,
  QUALITY_INDEX,
  HDD_SIZE_OPTIONS,
  FPS_POOL,
  FPS_SCALE,
  RES_BIAS,
  BITRATE_TABLE,
  RAID_MIN_DISKS,
  RAID_INFO,
  QUALITY_MULTIPLIER,
  PRESET_SCENES,
} from './const';

import * as XLSX from 'xlsx';
import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import { saveAs } from 'file-saver';
import {
  Server,
  Camera,
  Trash2,
  Plus,
  Settings2,
  Clock,
  Zap,
  Database,
  Monitor,
  Layers,
  Info,
  Edit2,
  Save,
  TrendingUp,
  LayoutGrid,
} from 'lucide-react';

const SHOW_EVENT_CONFIG = false;

const formatStorageSize = sizeTB => {
  if (sizeTB < 1) {
    return `${Math.round(sizeTB * 1024)} GB`;
  }

  return `${Number(sizeTB.toFixed(3))} TB`;
};

const cameraTypes = Object.fromEntries(
  Object.entries(CAMERA_MODEL).map(([cameraType, preset]) => [
    cameraType,
    preset.resolutions.map(value => ({
      label: value,
      value,
    })),
  ]),
);

const dualAllowedResolutions = Object.fromEntries(
  Object.entries(CAMERA_MODEL).map(([cameraType, preset]) => [cameraType, [...preset.dualAllowed]]),
);

const getFpsOptions = recorderModel => {
  const pool = FPS_POOL;
  const maxFps = recorderModel?.maxFps ?? Math.max(...pool);

  return pool.filter(fps => fps <= maxFps);
};

const getGroupLabel = (group, index) => {
  return group.title?.trim() || '';
};

const SummaryRow = ({ label, icon, color, cfg, mbps }) => (
  <div className="grid grid-cols-12 text-[9px] font-bold text-slate-500 py-0.5">
    <div className={`col-span-1 flex items-center gap-1 ${color}`}>
      {icon}
      <span>{label}</span>
    </div>
    <div className="col-span-2 text-center">{cfg.codec}</div>
    <div className="col-span-3">{cfg.outResLabel ?? cfg.outRes ?? cfg.res?.label ?? cfg.res ?? '-'}</div>
    <div className="col-span-1 text-center">{cfg.fps}</div>
    <div className="col-span-2 text-center">{cfg.qual}</div>
    <div className="col-span-1 text-center">{cfg.hours}H</div>
    <div className="col-span-2 text-right">{mbps.toFixed(1)} Mbps</div>
  </div>
);

const calcGroupMbps = cfg => {
  return calcBandwidthMbps({
    res: cfg.res,
    fps: cfg.fps,
    qual: cfg.qual,
    codec: cfg.codec,
    useIC: cfg.useIC,
  });
};

const calcBandwidthMbps = ({ res, fps, qual, codec, useIC }) => {
  const resKey = res?.value;
  const baseList = BITRATE_TABLE[resKey];
  if (!baseList) return 0;

  const qIdx = QUALITY_INDEX[qual];
  const baseKbps = baseList[qIdx];

  const scale = FPS_SCALE[fps] ?? FPS_SCALE[30];
  const bias = RES_BIAS[resKey] ?? 0;

  let kbps = (baseKbps * (scale + bias)) / (FPS_SCALE[30] + bias);

  if (codec === 'H.265') kbps /= 2;

  if (useIC) {
    if (codec === 'H.265') kbps *= 0.687;
    if (codec === 'H.264') kbps *= 0.625;
  }
  return kbps / 1000; // Mbps
};

const calcGroupPeakMbps = group => {
  const t = calcGroupMbps({
    ...group.time,
    type: group.type,
    useIC: group.useIC,
  });
  const e = calcGroupMbps({
    ...group.event,
    type: group.type,
    useIC: group.useIC,
  });
  const d = group.useDualTrackRecording
    ? calcGroupMbps({
        ...group.dual,
        type: group.type,
        useIC: group.useIC,
      })
    : 0;

  return Math.max(t, e, d) * group.qty;
};

const isDualResolutionAllowed = (camType, resValue) => {
  const allowed = dualAllowedResolutions[camType];
  if (!allowed) return true;

  return allowed.includes(resValue);
};

const getDefaultDualResolution = camType => {
  const resList = cameraTypes[camType] || [];

  const allowed = dualAllowedResolutions[camType] || [];
  return resList.find(r => allowed.includes(r.value)) || resList[0] || null;
};

const getHddQtyOptions = nvr => {
  const max = nvr.hdd;

  if (nvr.evenHddOnly) {
    return Array.from({ length: Math.floor(max / 2) }, (_, i) => (i + 1) * 2);
  }

  return Array.from({ length: max }, (_, i) => i + 1);
};

const getResPixels = resStr => {
  const match = resStr.match(/(\d+)x(\d+)/);
  if (!match) return 2073600;
  return parseInt(match[1]) * parseInt(match[2]);
};

export default function App() {
  const recorderModels = RECORDER_MODEL;
  const [selectedRecorder, setSelectedRecorder] = useState(null);
  const [camType, setCamType] = useState('');
  const [camQty, setCamQty] = useState(1);

  const calcMbps = (cfg, ic) => {
    return calcGroupMbps({
      ...cfg,
      type: camType,
      useIC: ic,
    });
  };

  const getResolutionText = cfg => {
    if (cfg.outResLabel) return cfg.outResLabel;
    if (cfg.res?.label) return cfg.res.label;
    if (cfg.outRes) return cfg.outRes;
    return '-';
  };

  const exportToPDF = () => {
    const doc = new jsPDF('p', 'mm', 'a4');

    let y = 15;

    /* =====================
     TITLE
    ====================== */
    doc.setFontSize(16);
    doc.text('Storage Calculator Result', 105, y, { align: 'center' });
    y += 8;

    doc.setFontSize(10);
    doc.text(`Recorder Model : ${selectedRecorder.name || '-'}`, 14, y);
    doc.text(`Generated : ${new Date().toLocaleDateString()}`, 150, y);
    y += 6;

    /* =====================
     NVR SUMMARY
    ====================== */
    doc.setFontSize(12);
    doc.text('Recorder Summary', 14, y);
    y += 3;

    autoTable(doc, {
      startY: y,
      head: [['Item', 'Value']],
      body: [
        ['Recorder Model', selectedRecorder.name || '-'],
        ['Channels Used', `${totals.totalCh} / ${selectedRecorder.ch}`],
        ['Total Throughput (Mbps)', `${totals.maxThroughputMbps.toFixed(0)} / ${selectedRecorder.maxMbps}`],
        ['HDD', `${hddQty} EA × ${formatStorageSize(hddSize)}`],
        ['RAID Mode', raidOption],
        ['Usable Storage', formatStorageSize(totals.usableTB)],
        ['Estimated Retention (Days)', totals.estimatedDays.toFixed(0)],
      ],
      theme: 'grid',
      styles: { fontSize: 9 },
      columnStyles: {
        0: { cellWidth: 60 },
        1: { cellWidth: 40 },
      },
      headStyles: {
        fillColor: [225, 235, 255],
        textColor: [30, 64, 175],
        fontStyle: 'bold',
      },
    });

    y = doc.lastAutoTable.finalY + 8;

    /* =====================
     CAMERA GROUPS
    ====================== */
    doc.setFontSize(12);
    doc.text('Camera Groups', 14, y);
    y += 3;

    const tableBody = [];

    let grandQty = 0;
    let grandHours = 0;
    let grandMbps = 0;
    let grandDaily = 0;

    cameras.forEach((c, idx) => {
      const tMbps = calcGroupMbps({ ...c.time, type: c.type, useIC: c.useIC });
      const eMbps = calcGroupMbps({ ...c.event, type: c.type, useIC: c.useIC });
      const dMbps = c.useDualTrackRecording && c.dual ? calcGroupMbps({ ...c.dual, type: c.type, useIC: c.useIC }) : 0;
      const tDaily = (tMbps * 3600 * c.time.hours * c.qty) / 8 / 1024;
      const eDaily = (eMbps * 3600 * c.event.hours * c.qty) / 8 / 1024;
      const dDaily = (dMbps * 3600 * c.dual.hours * c.qty) / 8 / 1024;

      tableBody.push([
        getGroupLabel(c, idx),
        c.type,
        c.qty,
        c.sceneLabel,
        'HQ',
        c.time.codec,
        getResolutionText(c.time),
        c.time.fps,
        c.time.qual,
        c.time.hours,
        tMbps.toFixed(1),
        tDaily.toFixed(1),
      ]);

      if (SHOW_EVENT_CONFIG) {
        tableBody.push([
          getGroupLabel(c, idx),
          c.type,
          c.qty,
          c.sceneLabel,
          'Event',
          c.event.codec,
          getResolutionText(c.event),
          c.event.fps,
          c.event.qual,
          c.event.hours,
          eMbps.toFixed(1),
          eDaily.toFixed(1),
        ]);
      }

      if (c.useDualTrackRecording && c.dual) {
        tableBody.push([
          getGroupLabel(c, idx),
          c.type,
          c.qty,
          c.sceneLabel,
          'LT',
          c.dual.codec,
          getResolutionText(c.dual),
          c.dual.fps,
          c.dual.qual,
          c.dual.hours,
          dMbps.toFixed(1),
          dDaily.toFixed(1),
        ]);
      }
      const groupHours = c.time.hours + c.event.hours + (c.useDualTrackRecording && c.dual ? c.dual.hours : 0);
      const groupMbps = tMbps + eMbps + dMbps;
      const groupDaily = tDaily + eDaily + dDaily;

      tableBody.push([
        getGroupLabel(c, idx),
        c.type,
        c.qty,
        c.sceneLabel,
        'SUM',
        '-',
        '-',
        '-',
        '-',
        groupHours,
        '-',
        groupDaily.toFixed(1),
      ]);

      grandQty += c.qty;
      grandHours += groupHours * c.qty;
      grandMbps += groupMbps * c.qty;
      grandDaily += groupDaily;
    });

    tableBody.push(['TOTAL', '-', grandQty, '-', '-', '-', '-', '-', '-', '-', '-', grandDaily.toFixed(1)]);

    autoTable(doc, {
      startY: y,
      head: [
        [
          'Group Title',
          'Camera',
          'Qty',
          'Scene',
          'Rec',
          'Codec',
          'Resolution',
          'FPS',
          'Qual',
          'Hours',
          'Mbps',
          'Daily GB',
        ],
      ],
      body: tableBody,
      theme: 'grid',
      styles: { fontSize: 8 },
      headStyles: {
        fillColor: [225, 235, 255],
        textColor: [30, 64, 175],
        fontStyle: 'bold',
      },
    });

    doc.save(`Storage Calculator_${selectedRecorder.name || '-'}_${new Date().toLocaleDateString()}.pdf`);
  };

  const exportToExcel = () => {
    const rows = [];

    /* =====================
     NVR SUMMARY
    ====================== */
    rows.push(['RECORDER SUMMARY']);
    rows.push(['Item', 'Value']);
    rows.push(['NVR Model', selectedRecorder.name || '-']);
    rows.push(['Channels Used', `${totals.totalCh} / ${selectedRecorder.ch}`]);
    rows.push(['Total Throughput (Mbps)', `${totals.maxThroughputMbps.toFixed(0)} / ${selectedRecorder.maxMbps}`]);
    rows.push(['HDD', `${hddQty} EA × ${formatStorageSize(hddSize)}`]);
    rows.push(['RAID Mode', raidOption]);
    rows.push(['Usable Storage', formatStorageSize(totals.usableTB)]);
    rows.push(['Estimated Retention (Days)', totals.estimatedDays.toFixed(0)]);
    rows.push([]);

    /* =====================
     CAMERA GROUPS
    ====================== */
    rows.push(['CAMERA GROUPS']);
    rows.push([
      'Group Title',
      'Camera',
      'Qty',
      'Scene',
      'Rec',
      'Codec',
      'Resolution',
      'FPS',
      'Qual',
      'Hours',
      'Mbps',
      'Daily GB',
    ]);

    let grandQty = 0;
    let grandHours = 0;
    let grandMbps = 0;
    let grandDaily = 0;

    cameras.forEach((c, idx) => {
      const tMbps = calcGroupMbps({
        ...c.time,
        type: c.type,
        useIC: c.useIC,
      });

      const eMbps = calcGroupMbps({
        ...c.event,
        type: c.type,
        useIC: c.useIC,
      });

      const dMbps = c.useDualTrackRecording && c.dual ? calcGroupMbps({ ...c.dual, type: c.type, useIC: c.useIC }) : 0;

      const tDaily = (tMbps * 3600 * c.time.hours * c.qty) / 8 / 1024;
      const eDaily = (eMbps * 3600 * c.event.hours * c.qty) / 8 / 1024;
      const dDaily = (dMbps * 3600 * c.dual.hours * c.qty) / 8 / 1024;

      rows.push([
        getGroupLabel(c, idx),
        c.type,
        c.qty,
        c.sceneLabel,
        'HQ',
        c.time.codec,
        getResolutionText(c.time),
        c.time.fps,
        c.time.qual,
        c.time.hours,
        tMbps.toFixed(1),
        tDaily.toFixed(1),
      ]);

      if (SHOW_EVENT_CONFIG) {
        rows.push([
          getGroupLabel(c, idx),
          c.type,
          c.qty,
          c.sceneLabel,
          'Event',
          c.event.codec,
          getResolutionText(c.event),
          c.event.fps,
          c.event.qual,
          c.event.hours,
          eMbps.toFixed(1),
          eDaily.toFixed(1),
        ]);
      }

      if (c.useDualTrackRecording) {
        rows.push([
          getGroupLabel(c, idx),
          c.type,
          c.qty,
          c.sceneLabel,
          'LT',
          c.dual.codec,
          getResolutionText(c.dual),
          c.dual.fps,
          c.dual.qual,
          c.dual.hours,
          dMbps.toFixed(1),
          dDaily.toFixed(1),
        ]);
      }

      // Group TOTAL
      const groupHours = c.time.hours + c.event.hours + (c.useDualTrackRecording && c.dual ? c.dual.hours : 0);
      const groupMbps = tMbps + eMbps + dMbps;
      const groupDaily = tDaily + eDaily + dDaily;

      rows.push([
        getGroupLabel(c, idx),
        c.type,
        c.qty,
        c.sceneLabel,
        'TOTAL',
        '-',
        '-',
        '-',
        '-',
        groupHours,
        '-',
        groupDaily.toFixed(1),
      ]);

      grandQty += c.qty;
      grandHours += groupHours * c.qty;
      grandMbps += groupMbps * c.qty;
      grandDaily += groupDaily;
    });

    // GRAND TOTAL
    rows.push([]);
    rows.push(['TOTAL', '-', grandQty, '-', '-', '-', '-', '-', '-', '-', '-', grandDaily.toFixed(1)]);

    /*
    =====================
     SHEET
     ======================
    */
    const ws = XLSX.utils.aoa_to_sheet(rows);

    ws['!cols'] = [
      { wch: 6 },
      { wch: 10 },
      { wch: 5 },
      { wch: 10 },
      { wch: 6 },
      { wch: 7 },
      { wch: 14 },
      { wch: 5 },
      { wch: 6 },
      { wch: 6 },
      { wch: 7 },
      { wch: 9 },
    ];

    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'VA Simulation');

    const buffer = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
    saveAs(
      new Blob([buffer], { type: 'application/octet-stream' }),
      `Storage Calculator_${selectedRecorder.name || '-'}_${new Date().toLocaleDateString()}.xlsx`,
    );
  };

  useEffect(() => {
    if (recorderModels.length > 0) {
      setSelectedRecorder(recorderModels[0]);
    } else {
      setSelectedRecorder(null);
    }
  }, [recorderModels]);

  useEffect(() => {
    if (!camType) return;

    const resList = cameraTypes[camType];
    if (!resList || resList.length === 0) return;

    setTimeConfig(prev => {
      return { ...prev, res: resList.includes(prev.res) ? prev.res : resList[0] };
    });

    setEventConfig(prev => {
      return { ...prev, res: resList.includes(prev.res) ? prev.res : resList[0] };
    });

    setDualConfig(prev => {
      const found = resList.find(r => r.value === prev.res?.value);

      if (found && isDualResolutionAllowed(camType, found.value)) {
        return { ...prev, res: found };
      }

      return {
        ...prev,
        res: getDefaultDualResolution(camType),
        qual: prev.qual,
      };
    });
  }, [camType]);

  const [raidOption, setRaidOption] = useState('None');
  const [hddSize, setHddSize] = useState(2);
  const [hddQty, setHddQty] = useState(1);
  const [targetDays, setTargetDays] = useState(30);
  const [cameras, setCameras] = useState([]);
  const [groupTitle, setGroupTitle] = useState('Group 1');
  const [nextGroupNumber, setNextGroupNumber] = useState(2);
  const deployedGroupsRef = useRef(null);
  const shouldScrollToBottomRef = useRef(false);

  // Camera Group Settings (Add/Edit)
  const [editingId, setEditingId] = useState(null);
  const [formBackup, setFormBackup] = useState(null);

  const normalizeRes = r => (typeof r === 'string' ? { label: r, value: r } : r);

  const getDefaultRes = () => {
    const types = cameraTypes;
    if (!types) return null;
    const firstType = Object.keys(types)[0];
    const r = types[firstType]?.[0];
    return r;
  };

  const [timeConfig, setTimeConfig] = useState({
    res: getDefaultRes(),
    fps: 15,
    qual: 'Standard',
    codec: 'H.265',
    hours: 24,
  });

  const [eventConfig, setEventConfig] = useState({
    res: getDefaultRes(),
    fps: 30,
    qual: 'High',
    codec: 'H.265',
    hours: 0,
  });

  const [dualConfig, setDualConfig] = useState({
    res: getDefaultDualResolution(camType),
    fps: 15,
    qual: 'Standard',
    codec: 'H.265',
    hours: 24,
  });
  const [activeSceneId, setActiveSceneId] = useState('');
  const [showRaidTooltip, setShowRaidTooltip] = useState(false);
  const [showStorageTooltip, setShowStorageTooltip] = useState(false);
  const [useIC, setUseIC] = useState(false);
  const [useDualTrackRecording, setUseDualTrackRecording] = useState(true);

  useEffect(() => {
    const options = getFpsOptions(selectedRecorder);
    const maxAllowed = Math.max(...options);

    if (timeConfig.fps > maxAllowed) {
      setTimeConfig(prev => ({ ...prev, fps: maxAllowed }));
    }
    if (eventConfig.fps > maxAllowed) {
      setEventConfig(prev => ({ ...prev, fps: maxAllowed }));
    }
    if (dualConfig.fps > maxAllowed) {
      setDualConfig(prev => ({ ...prev, fps: maxAllowed }));
    }
  }, [selectedRecorder, timeConfig.fps, eventConfig.fps, dualConfig.fps]);

  useEffect(() => {
    if (!selectedRecorder) return;

    const options = getHddQtyOptions(selectedRecorder);

    if (selectedRecorder.evenHddOnly) {
      if (!options.includes(hddQty)) {
        setHddQty(options.includes(2) ? 2 : options[0]);
        return;
      }
    } else {
      if (!options.includes(hddQty)) {
        setHddQty(options[0]);
        return;
      }
    }

    if (raidOption !== 'None' && hddQty < RAID_MIN_DISKS[raidOption]) {
      setRaidOption('None');
    }
  }, [selectedRecorder, hddQty, raidOption]);

  useEffect(() => {
    const types = Object.keys(cameraTypes || {}).filter(type => {
      return true;
    });

    const defaultCamType = types[0] || '';
    const defaultRes = cameraTypes[defaultCamType]?.[0] || null;

    setGroupTitle('Group 1');
    setNextGroupNumber(2);

    setActiveSceneId('');
    setCamType(defaultCamType);
    setCamQty(1);

    setUseDualTrackRecording(true);
    setUseIC(false);

    setTimeConfig({
      res: defaultRes,
      fps: 15,
      qual: 'Standard',
      codec: 'H.265',
      hours: 24,
    });

    setEventConfig({
      res: defaultRes,
      fps: 30,
      qual: 'High',
      codec: 'H.265',
      hours: 0,
    });

    setDualConfig({
      res: getDefaultDualResolution(defaultCamType),
      fps: 15,
      qual: 'Standard',
      codec: 'H.265',
      hours: 24,
    });

    setEditingId(null);
    setFormBackup(null);
  }, [selectedRecorder]);

  // useEffect(() => {
  //   setDualConfig(prev => ({
  //     ...prev,
  //     hours: timeConfig.hours + eventConfig.hours,
  //   }));
  // }, [timeConfig.hours, eventConfig.hours]);

  const totals = useMemo(() => {
    let totalDailyGB = 0;
    let totalCh = 0;
    let maxThroughputMbps = 0;

    cameras.forEach(c => {
      totalCh += c.qty;
      const tMbps = calcGroupMbps({ ...c.time, type: c.type, useIC: c.useIC });
      const eMbps = calcGroupMbps({ ...c.event, type: c.type, useIC: c.useIC });

      const timeDaily = (tMbps * 3600 * c.time.hours * c.qty) / 8 / 1024;
      const eventDaily = (eMbps * 3600 * c.event.hours * c.qty) / 8 / 1024;

      const dMbps = c.useDualTrackRecording ? calcGroupMbps({ ...c.dual, type: c.type, useIC: c.useIC }) : 0;

      const dualDaily = c.useDualTrackRecording ? (dMbps * 3600 * c.dual.hours * c.qty) / 8 / 1024 : 0;

      totalDailyGB += timeDaily + eventDaily + dualDaily;
      maxThroughputMbps += Math.max(tMbps, eMbps, dMbps) * c.qty;
    });

    const rawTotalTB = hddSize * hddQty;
    let effectiveTB = rawTotalTB;

    if (raidOption === 'RAID1' && hddQty >= 2) effectiveTB = rawTotalTB / 2;
    if (raidOption === 'RAID5' && hddQty >= 3) effectiveTB = rawTotalTB - hddSize;
    if (raidOption === 'RAID6' && hddQty >= 4) effectiveTB = rawTotalTB - hddSize * 2;
    if (raidOption === 'RAID10' && hddQty >= 4) effectiveTB = rawTotalTB / 2;

    const usableTB = effectiveTB;
    const estimatedDays = totalDailyGB > 0 ? (usableTB * 1024) / totalDailyGB : 0;

    return {
      totalDailyGB,
      totalCh,
      maxThroughputMbps,
      usableTB,
      estimatedDays,
    };
  }, [cameras, hddSize, hddQty, raidOption, selectedRecorder]);

  const requiredGB = totals.totalDailyGB * targetDays;
  const requiredTB = requiredGB / 1024;

  const requiredStorageLabel = requiredTB < 1 ? formatStorageSize(requiredTB) : `${requiredTB.toFixed(1)} TB`;

  const storagePercent = totals.usableTB > 0 ? (requiredTB / totals.usableTB) * 100 : null;

  const handleNvrChange = e => {
    const model = recorderModels.find(m => m.name === e.target.value);
    if (model) {
      setSelectedRecorder(model);
      setRaidOption('None');
      setHddQty(1);
      setCameras([]);
      setEditingId(null);
      setActiveSceneId('');
    }
  };

  const handlePresetChange = e => {
    const sceneId = e.target.value;
    setActiveSceneId(sceneId);
    if (!sceneId) return;

    const scene = PRESET_SCENES.find(s => s.id === sceneId);
    if (!scene) return;
    const resList = cameraTypes[camType];
    const pickRes = idx => resList[Math.min(idx, resList.length - 1)];

    setTimeConfig(tc => ({
      ...tc,
      res: pickRes(scene.time.resIndex),
      fps: scene.time.fps,
      qual: scene.time.qual,
      codec: scene.time.codec,
      hours: scene.time.hours,
    }));

    setEventConfig(ec => ({
      ...ec,
      res: pickRes(scene.event.resIndex),
      fps: scene.event.fps,
      qual: scene.event.qual,
      codec: scene.event.codec,
      hours: scene.event.hours,
    }));
  };

  const handleAddOrUpdateCamera = () => {
    const capacityLimit = editingId
      ? totals.totalCh - cameras.find(c => c.id === editingId).qty + camQty
      : totals.totalCh + camQty;

    if (capacityLimit > selectedRecorder.ch) {
      alert(
        'Unable to add camera.\nThe NVR has reached its maximum channel capacity.\nPlease remove an existing camera before adding a new one.',
      );
      return;
    }

    const defaultGroupName = `Group ${cameras.length + 1}`;

    if (!groupTitle.trim()) {
      alert('Please enter a group title.');
      return;
    }

    const normalizedGroupTitle = groupTitle.trim().toLowerCase();

    const isDuplicateGroupTitle = cameras.some(
      c => c.id !== editingId && c.title?.trim().toLowerCase() === normalizedGroupTitle,
    );

    if (isDuplicateGroupTitle) {
      alert('Group title already exists. Please enter a different group title.');
      return;
    }

    const newGroup = {
      id: editingId || Math.random().toString(36).substr(2, 9),
      title: groupTitle.trim(),
      type: camType,
      qty: camQty,
      sceneId: activeSceneId,
      useIC,
      useDualTrackRecording,
      sceneLabel: PRESET_SCENES.find(s => s.id === activeSceneId)?.name || 'User',
      time: {
        res: timeConfig.res,
        fps: timeConfig.fps,
        qual: timeConfig.qual,
        codec: timeConfig.codec,
        hours: timeConfig.hours,
      },

      event: {
        res: eventConfig.res,
        fps: eventConfig.fps,
        qual: eventConfig.qual,
        codec: eventConfig.codec,
        hours: eventConfig.hours,
      },

      dual: {
        res: dualConfig.res,
        fps: dualConfig.fps,
        qual: dualConfig.qual,
        codec: dualConfig.codec,
        hours: dualConfig.hours,
      },
    };

    const newGroupMbps = calcGroupPeakMbps(newGroup);

    const currentMbps = editingId
      ? totals.maxThroughputMbps - calcGroupPeakMbps(cameras.find(c => c.id === editingId))
      : totals.maxThroughputMbps;

    const expectedTotalMbps = currentMbps + newGroupMbps;

    if (expectedTotalMbps > selectedRecorder.maxMbps) {
      alert(
        `Unable to add camera group. Adding this group would exceed the NVR bandwidth limit.\n\n` +
          `Expected Throughput: ${expectedTotalMbps.toFixed(0)} Mbps\n` +
          `NVR Limit: ${selectedRecorder.maxMbps} Mbps`,
      );

      return;
    }

    if (editingId) {
      setCameras(cameras.map(c => (c.id === editingId ? newGroup : c)));
      setEditingId(null);
    } else {
      shouldScrollToBottomRef.current = true;
      setCameras([...cameras, newGroup]);
      setGroupTitle(`Group ${nextGroupNumber}`);
      setNextGroupNumber(prev => prev + 1);
    }

    resetInputForm();
  };

  useEffect(() => {
    if (shouldScrollToBottomRef.current && deployedGroupsRef.current) {
      deployedGroupsRef.current.scrollTop = deployedGroupsRef.current.scrollHeight;
      shouldScrollToBottomRef.current = false;
    }
  }, [cameras]);

  const handleEdit = camera => {
    setFormBackup({
      groupTitle,
      camType,
      camQty,
      timeConfig,
      eventConfig,
      dualConfig,
      useIC,
      useDualTrackRecording,
      activeSceneId,
    });
    setEditingId(camera.id);
    setGroupTitle(camera.title || '');
    setCamType(camera.type);
    setCamQty(camera.qty);
    setUseIC(camera.useIC ?? false);
    setUseDualTrackRecording(camera.useDualTrackRecording ?? false);
    setDualConfig(
      camera.dual ?? {
        res: getDefaultRes(),
        fps: 15,
        qual: 'Standard',
        codec: 'H.265',
        hours: 24,
      },
    );
    setTimeConfig({ ...camera.time });
    setEventConfig({ ...camera.event });
    setActiveSceneId(camera.sceneId || '');
  };

  const resetInputForm = () => {
    if (formBackup) {
      setGroupTitle(formBackup.groupTitle);
      setCamType(formBackup.camType);
      setCamQty(formBackup.camQty);
      setTimeConfig(formBackup.timeConfig);
      setEventConfig(formBackup.eventConfig);
      setDualConfig(formBackup.dualConfig);
      setUseIC(formBackup.useIC);
      setUseDualTrackRecording(formBackup.useDualTrackRecording ?? false);
      setActiveSceneId(formBackup.activeSceneId);
    } else {
      setGroupTitle(`Group ${nextGroupNumber}`);
    }
    setEditingId(null);
    setFormBackup(null);
  };

  if (!selectedRecorder) {
    return (
      <div className="min-h-screen flex items-center justify-center text-slate-400">
        Initializing recorder configuration...
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#f8f9fa] pb-20 font-sans text-slate-900">
      <div className="sticky top-0 z-50 bg-white/80 backdrop-blur-md border-b border-slate-200 shadow-sm">
        <div className="max-w-7xl mx-auto px-6 py-2 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="bg-orange-500 p-2 rounded-lg text-white">
              <Server size={16} />
            </div>
            <div>
              <p className="text-[9px] font-black text-orange-6nn00 uppercase leading-none mb-1">Active Recorder</p>
              <h1 className="text-sm font-black text-slate-800 leading-none">{selectedRecorder.name || '-'}</h1>
            </div>
          </div>

          <div className="invisible hidden md:flex flex-1 justify-center gap-12">
            <div className="text-center">
              <span className="text-[9px] font-bold text-slate-400 uppercase block">Channels</span>
              <span
                className={`text-sm font-black ${totals.totalCh > selectedRecorder.ch ? 'text-rose-500' : 'text-slate-700'}`}
              >
                {totals.totalCh} <span className="text-[10px] opacity-30">/ {selectedRecorder.ch}</span>
              </span>
            </div>
            <div className="text-center">
              <span className="text-[9px] font-bold text-slate-400 uppercase block">Available Storage</span>
              <span className="text-sm font-black text-black-600">{formatStorageSize(totals.usableTB)}</span>
            </div>
            <div className="text-center">
              <span className="text-[9px] font-bold text-slate-400 uppercase block">Total Throughput</span>
              <span
                className={`text-sm font-black ${totals.maxThroughputMbps > selectedRecorder.maxMbps ? 'text-rose-500' : 'text-black-600'}`}
              >
                {totals.maxThroughputMbps.toFixed(0)}{' '}
                <span className="text-[10px] opacity-30">/ {selectedRecorder.maxMbps} Mbps</span>
              </span>
            </div>
          </div>
          <button
            onClick={exportToExcel}
            className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black rounded-lg"
          >
            Export Excel
          </button>
          <button
            onClick={exportToPDF}
            className="px-4 py-2 bg-rose-600 hover:bg-rose-700 text-white text-xs font-black rounded-lg"
          >
            Export PDF
          </button>

          <div className="flex items-center gap-3">
            <div className="flex items-center gap-4 bg-[#F58026] text-white px-4 py-1.5 rounded-lg shadow-md">
              <div className="text-center">
                <p className="text-[8px] font-bold text-white uppercase opacity-50">Est. Retention</p>
                <p
                  className={`text-sm font-black ${totals.estimatedDays < targetDays ? 'text-rose-600' : 'text-white'}`}
                >
                  {totals.estimatedDays.toFixed(0)}{' '}
                  <span className="text-[9px] font-normal text-white opacity-50">Days</span>
                </p>
              </div>
              <div className="w-px h-6 bg-slate-700"></div>
              <div className="text-center">
                <p className="text-[8px] font-bold text-white uppercase opacity-50">Target</p>
                <p className="text-sm font-black">
                  {targetDays} <span className="text-[9px] font-normal opacity-50">Days</span>
                </p>
              </div>
            </div>
          </div>
        </div>
      </div>

      <main className="max-w-7xl mx-auto px-6 py-6 grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Left: System Config */}
        <div className="lg:col-span-3 space-y-6">
          <section className="bg-white rounded-2xl p-5 shadow-sm border border-slate-200">
            <div className="flex justify-between items-center mb-5">
              <h2 className="text-[10px] font-black text-slate-500 uppercase tracking-widest flex items-center gap-2">
                <Settings2 size={14} /> System Setup
              </h2>
            </div>
            <div className="space-y-4">
              <div>
                <label className="text-[9px] font-black text-slate-400 uppercase mb-1 block">Recorder Model</label>
                <select
                  className="w-full bg-white border border-slate-200 rounded-lg p-2 text-xs font-bold text-black-700 outline-none focus:ring-1 focus:ring-orange-500"
                  value={selectedRecorder.name || '-'}
                  onChange={handleNvrChange}
                >
                  {recorderModels.map(m => (
                    <option key={m.name} value={m.name}>
                      {m.name}
                    </option>
                  ))}
                </select>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-[9px] font-black text-slate-400 uppercase mb-1 block">SSD Qty (EA)</label>

                  <select
                    className="w-full bg-white border border-slate-200 rounded-lg p-2 text-xs font-bold outline-none focus:ring-1 focus:ring-orange-500"
                    value={hddQty}
                    onChange={e => setHddQty(Number(e.target.value))}
                  >
                    {selectedRecorder &&
                      getHddQtyOptions(selectedRecorder).map(qty => (
                        <option key={qty} value={qty}>
                          {qty}
                        </option>
                      ))}
                  </select>
                </div>
                <div className="relative">
                  <div className="flex items-center gap-1 mb-1">
                    <label className="text-[9px] font-black text-slate-400 uppercase">Size (GB/TB)</label>
                  </div>
                  <select
                    className="w-full bg-white border border-slate-200 rounded-lg p-2 text-xs font-bold outline-none focus:ring-1 focus:ring-orange-500"
                    value={hddSize}
                    onChange={e => setHddSize(Number(e.target.value))}
                  >
                    {HDD_SIZE_OPTIONS.map(size => (
                      <option key={size} value={size}>
                        {formatStorageSize(size)}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="relative">
                <div className="flex items-center gap-1 mb-1">
                  <label className="text-[9px] font-black text-slate-400 uppercase">RAID Mode</label>
                  <button
                    onMouseEnter={() => setShowRaidTooltip(true)}
                    onMouseLeave={() => setShowRaidTooltip(false)}
                    className="text-red-600"
                  >
                    <Info size={10} />
                  </button>
                </div>
                {showRaidTooltip && (
                  <div className="absolute bottom-full left-0 mb-2 w-full z-10 bg-slate-800 text-white text-[10px] p-3 rounded-lg shadow-xl leading-relaxed">
                    <p className="font-bold text-blue-300 mb-1">{raidOption} Info</p>
                    {RAID_INFO[raidOption]}
                  </div>
                )}
                <select
                  className="w-full bg-white border border-slate-200 rounded-lg p-2 text-xs font-bold outline-none focus:ring-1 focus:ring-orange-500"
                  value={raidOption}
                  onChange={e => setRaidOption(e.target.value)}
                >
                  {selectedRecorder.raids.map(r => (
                    <option key={r} value={r} disabled={hddQty < RAID_MIN_DISKS[r]}>
                      {r}
                    </option>
                  ))}
                </select>
              </div>

              <div className="pt-2">
                <div className="flex justify-between items-center mb-1">
                  <label className="text-[9px] font-black text-slate-400 uppercase">Target Retention</label>
                  <span className="text-[10px] font-black text-orange-600">{targetDays} Days</span>
                </div>
                <input
                  type="range"
                  min="1"
                  max="120"
                  value={targetDays}
                  onChange={e => setTargetDays(Number(e.target.value))}
                  className="w-full h-1 bg-slate-100 rounded-lg appearance-none accent-orange-600 cursor-pointer"
                />
              </div>
            </div>
          </section>

          {/* Metrics Visualized */}
          <div className="bg-[#F58026] rounded-2xl p-5 text-white shadow-lg space-y-9">
            {/* Channel Usage */}
            <div className="relative after:absolute after:inset-x-0 after:-bottom-5 after:h-px after:bg-white/30 after:content-['']">
              <div className="mb-2 flex items-center justify-between">
                <span className="flex items-center gap-2 text-[10px] font-black uppercase text-white opacity-60">
                  <span aria-hidden="true" className="h-4 w-[3px] rounded-full bg-white/70" />
                  Channel Usage
                </span>
                <LayoutGrid size={14} className="text-white opacity-60" aria-hidden="true" />
              </div>

              <div className="mb-2 flex items-end justify-between gap-2">
                <p className="text-sm font-bold text-white">
                  <span className="text-lg">{totals.totalCh}</span>
                  {' / '}
                  <span className="text-lg">{selectedRecorder.ch}</span>
                  {' Channels'}
                </p>
                <p className="text-[10px] font-bold text-white">
                  {selectedRecorder.ch > 0 ? `${Math.round((totals.totalCh / selectedRecorder.ch) * 100)}%` : '—'}
                </p>
              </div>

              <div aria-hidden="true" className="flex gap-px">
                {Array.from({ length: selectedRecorder.ch }, (_, index) => (
                  <span
                    key={index}
                    className={`h-1.5 min-w-0 flex-1 rounded-full ${
                      index < totals.totalCh ? 'bg-[#00858C]' : 'bg-white opacity-40'
                    }`}
                  />
                ))}
              </div>

              <p className="mt-1 text-[10px] font-bold text-white">
                {Math.max(0, selectedRecorder.ch - totals.totalCh)}{' '}
                {selectedRecorder.ch - totals.totalCh === 1 ? 'channel' : 'channels'} available
              </p>
            </div>

            <div>
              <div className="flex items-center justify-between mb-2">
                <span className="flex items-center gap-2 text-[10px] font-black uppercase text-white opacity-60">
                  <span aria-hidden="true" className="h-4 w-[3px] rounded-full bg-white/60" />
                  Storage Usage (Est.)
                </span>
                <Database size={14} className="text-white-500 opacity-60" />
              </div>
              <div className="flex items-end justify-between gap-2 mb-2">
                <div>
                  <p className="pt-4 whitespace-nowrap text-sm font-bold text-white">
                    <span className="relative">
                      <span className="absolute bottom-full left-0 mb-0.5 text-[9px] font-medium text-white">
                        Required
                      </span>
                      <span className="text-lg">{requiredStorageLabel.split(' ')[0]}</span>{' '}
                      {requiredStorageLabel.split(' ')[1]}
                    </span>
                    {' / '}
                    <span className="relative">
                      <span className="absolute bottom-full left-0 mb-0.5 text-[9px] font-medium text-white">
                        Usable
                      </span>
                      <span className="text-lg">{formatStorageSize(totals.usableTB).split(' ')[0]}</span>{' '}
                      {formatStorageSize(totals.usableTB).split(' ')[1]}
                    </span>
                  </p>
                  {/* {requiredTB >= 1 && (
                    <p className="mt-0.5 text-[10px] font-medium text-white/70">≈ {requiredGB.toFixed(0)} GB</p>
                  )} */}
                </div>

                <div className="shrink-0 text-right">
                  <p className="text-[10px] font-bold text-white">
                    {storagePercent === null ? '—' : `${storagePercent.toFixed(0)}%`}
                  </p>
                  {/* <p className="text-[10px] font-bold text-white/70">Target {targetDays}D</p> */}
                </div>
              </div>
              <div className="w-full bg-white/[0.35] h-1.5 rounded-full overflow-hidden">
                <div
                  className={`h-full transition-all duration-500  ${totals.estimatedDays < targetDays ? 'bg-[#D92350]' : 'bg-[#00858C]'}`}
                  style={{ width: `${Math.min(100, storagePercent ?? 0)}%` }}
                ></div>
              </div>
              <div className="mt-1 flex items-center justify-between gap-2">
                {/* Estimated Retention */}
                <p className="text-[10px] font-medium text-white">
                  Est. Retention:{' '}
                  <span className={`font-bold ${totals.estimatedDays < targetDays ? 'text-[#D92350]' : 'text-white'}`}>
                    {totals.estimatedDays.toFixed(0)} {totals.estimatedDays.toFixed(0) === '1' ? 'day' : 'days'}
                  </span>
                </p>

                {/* Target Retention */}
                <p className="text-[10px] font-medium text-white">
                  Target:{' '}
                  <span className="font-bold">
                    {targetDays} {Number(targetDays) === 1 ? 'day' : 'days'}
                  </span>
                </p>
              </div>
            </div>

            <div className="relative before:absolute before:inset-x-0 before:-top-5 before:h-px before:bg-white/30 before:content-['']">
              <div className="flex items-center justify-between mb-2">
                <span className="flex items-center gap-2 text-[10px] font-black uppercase text-white opacity-60">
                  <span aria-hidden="true" className="h-4 w-[3px] rounded-full bg-white/60" />
                  Bandwidth Load
                </span>
                <TrendingUp size={14} className="text-white/60" />
              </div>
              <div className="flex justify-between items-end mb-2">
                <p className="text-sm font-bold text-white">
                  <span className="text-lg">{totals.maxThroughputMbps.toFixed(0)}</span>
                  {' / '}
                  <span className="text-lg">{selectedRecorder.maxMbps}</span>
                  {' Mbps'}
                </p>
                <p className="text-[10px] font-bold text-white">
                  {((totals.maxThroughputMbps / selectedRecorder.maxMbps) * 100).toFixed(0)}%
                </p>
              </div>
              <div className="w-full bg-white/[0.35] h-1.5 rounded-full overflow-hidden">
                <div
                  className={`h-full transition-all duration-500 ring-1 ring-inset ${totals.maxThroughputMbps > selectedRecorder.maxMbps ? 'bg-[#D92350]' : 'bg-[#00858C]'}`}
                  style={{
                    width: `${Math.min(100, (totals.maxThroughputMbps / selectedRecorder.maxMbps) * 100)}%`,
                  }}
                ></div>
              </div>
            </div>
          </div>
        </div>

        {/* Right: Camera Management */}
        <div className="lg:col-span-9 space-y-6">
          <section
            className={`bg-white rounded-2xl p-6 shadow-sm border-2 transition-all duration-300 ${editingId ? 'border-blue-400 ring-2 ring-blue-500/10' : 'border-orange-300'}`}
          >
            <div className="flex items-center justify-between mb-2">
              <div className="flex items-center gap-3">
                <div
                  className={`w-8 h-8 rounded-lg flex items-center justify-center ${
                    editingId ? 'bg-blue-600 text-white' : 'bg-orange-50 text-orange-600'
                  }`}
                >
                  {editingId ? <Edit2 size={16} /> : <Camera size={18} />}
                </div>

                <h2 className="gap-1 text-sm font-black text-slate-800">
                  {editingId ? 'Edit Camera Group' : 'Add Camera Group'}
                </h2>

                {/* Group Title Input */}
                <div className="ml-3 flex items-center gap-1 border-l border-slate-100 pl-3">
                  <span className="text-[9px] font-black text-slate-400 uppercase whitespace-nowrap">Group Title</span>
                  <input
                    type="text"
                    placeholder="Enter group title"
                    value={groupTitle}
                    onChange={e => setGroupTitle(e.target.value)}
                    className="w-36 bg-white border border-slate-200 rounded-md px-2 py-1 text-[10px] font-bold text-black outline-none focus:ring-1 focus:ring-orange-500"
                  />
                </div>
              </div>

              <div className="ml-4 flex items-center gap-2 white p-1 rounded-xl border border-slate-200 focus-within:border-orange-500 focus-within:ring-0.5 focus-within:ring-orange-500">
                <div className="flex items-center gap-2 px-3 py-1.5">
                  <span className="text-[9px] font-black text-slate-400 uppercase">Camera</span>
                  <select
                    className="bg-transparent text-xs font-bold outline-none w-[150px] truncate"
                    value={camType}
                    onChange={e => {
                      const nextCamType = e.target.value;

                      setCamType(nextCamType);
                      setActiveSceneId('');

                      setDualConfig(prev => ({
                        ...prev,
                        res: getDefaultDualResolution(nextCamType),
                        qual: prev.qual,
                      }));
                    }}
                  >
                    {Object.keys(cameraTypes || {})
                      .filter(type => {
                        return true;
                      })
                      .map(type => (
                        <option key={type} value={type}>
                          {type}
                        </option>
                      ))}
                  </select>
                </div>
                <div className="w-px h-4 bg-slate-200"></div>
                <div className="flex items-center gap-2 px-3 py-1.5">
                  <span className="text-[9px] font-black text-slate-400 uppercase">Qty</span>
                  <input
                    type="number"
                    min="1"
                    className="w-10 bg-transparent text-xs font-bold text-center outline-none"
                    value={camQty}
                    onChange={e => setCamQty(Number(e.target.value))}
                  />
                </div>
              </div>
            </div>
            {/* Intelligent Codec Option */}
            <div className="flex justify-end gap-6 px-4 py-1 mb-1">
              <label className="flex items-center gap-2 cursor-pointer whitespace-nowrap">
                <input
                  type="checkbox"
                  checked={useDualTrackRecording}
                  onChange={e => {
                    const checked = e.target.checked;
                    setUseDualTrackRecording(checked);

                    if (checked) {
                      setDualConfig(prev => ({
                        ...prev,
                        res: getDefaultDualResolution(camType),
                        qual: prev.qual,
                      }));
                    }
                  }}
                  className="accent-purple-600"
                />
                <span className="text-[10px] font-black text-slate-600 uppercase">Use Dual Track Recording</span>
              </label>
              <label className="flex items-center gap-2 cursor-pointer whitespace-nowrap">
                <input
                  type="checkbox"
                  checked={useIC}
                  onChange={e => setUseIC(e.target.checked)}
                  className="accent-orange-600"
                />
                <span className="text-[10px] font-black text-slate-600 uppercase">Use Intelligent Codec</span>
              </label>
            </div>

            <div className="bg-slate-50 border border-slate-200 rounded-xl overflow-hidden mb-4">
              <div className="grid grid-cols-12 bg-white border-b border-slate-200 py-2 px-4">
                <div className="col-span-2 text-[9px] font-black text-slate-400 ">Recording</div>
                <div className="col-span-2 text-[9px] font-black text-slate-400 text-center">Codec</div>
                <div className="col-span-3 text-[9px] font-black text-slate-400 text-center">Resolution</div>
                <div className="col-span-1 text-[9px] font-black text-slate-400 text-center">FPS</div>
                <div className="col-span-2 text-[9px] font-black text-slate-400 text-center">Quality</div>
                <div className="col-span-1 text-[9px] font-black text-slate-400 text-center">Hours</div>
                <div className="col-span-1 text-[9px] font-black text-slate-400 text-right">Mbps</div>
              </div>

              <div className="grid grid-cols-12 items-center py-3 px-4 bg-white/50">
                <div className="col-span-2 flex items-center gap-2">
                  <Clock size={14} className="text-blue-500" />
                  <span className="text-xs font-black text-blue-600 uppercase">HQ</span>
                </div>
                <div className="col-span-2 px-2">
                  <select
                    className={`w-full bg-white border border-slate-200 rounded-md py-1 px-1.5 text-[11px] font-bold text-center focus:outline-none focus:ring-[0.5px] ${
                      editingId
                        ? 'focus:border-blue-500 focus:ring-blue-500'
                        : 'focus:border-orange-500 focus:ring-orange-500'
                    }`}
                    onChange={e => setTimeConfig({ ...timeConfig, codec: e.target.value })}
                  >
                    <option>H.265</option>
                    <option>H.264</option>
                  </select>
                </div>
                <div className="col-span-3 px-2">
                  <select
                    className={`w-full bg-white border border-slate-200 rounded-md py-1 px-1.5 text-[11px] font-bold text-center focus:outline-none focus:ring-[0.5px] ${
                      editingId
                        ? 'focus:border-blue-500 focus:ring-blue-500'
                        : 'focus:border-orange-500 focus:ring-orange-500'
                    }`}
                    value={timeConfig.res?.value}
                    onChange={e => {
                      const selected = cameraTypes[camType].find(r => r.value === e.target.value);
                      setTimeConfig({ ...timeConfig, res: selected });
                    }}
                  >
                    {cameraTypes[camType]?.map(r => (
                      <option key={r.value} value={r.value}>
                        {r.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="col-span-1 px-2">
                  <select
                    value={timeConfig.fps}
                    className={`w-full bg-white border border-slate-200 rounded-md py-1 px-1.5 text-[11px] font-bold text-center focus:outline-none focus:ring-[0.5px] ${
                      editingId
                        ? 'focus:border-blue-500 focus:ring-blue-500'
                        : 'focus:border-orange-500 focus:ring-orange-500'
                    }`}
                    onChange={e => setTimeConfig({ ...timeConfig, fps: Number(e.target.value) })}
                  >
                    {getFpsOptions(selectedRecorder).map(fps => (
                      <option key={fps} value={fps}>
                        {fps}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="col-span-2 px-2">
                  <select
                    className={`w-full bg-white border border-slate-200 rounded-md py-1 px-1.5 text-[11px] font-bold text-center focus:outline-none focus:ring-[0.5px] ${
                      editingId
                        ? 'focus:border-blue-500 focus:ring-blue-500'
                        : 'focus:border-orange-500 focus:ring-orange-500'
                    }`}
                    value={timeConfig.qual}
                    onChange={e => setTimeConfig({ ...timeConfig, qual: e.target.value })}
                  >
                    {Object.keys(QUALITY_MULTIPLIER).map(q => (
                      <option key={q} value={q}>
                        {q}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="col-span-1 px-2">
                  <input
                    type="number"
                    min={0}
                    max={24 - eventConfig.hours}
                    value={timeConfig.hours}
                    onChange={e => {
                      e.target.value = e.target.value.replace(/^0+(?=\d)/, '');
                      const v = Number(e.target.value);
                      setTimeConfig({
                        ...timeConfig,
                        hours: Math.min(v, 24 - eventConfig.hours),
                      });
                    }}
                    className={`w-full bg-white border border-slate-200 rounded-md py-1 px-1.5 text-[11px] font-bold text-center focus:outline-none focus:ring-[0.5px] ${
                      editingId
                        ? 'focus:border-blue-500 focus:ring-blue-500'
                        : 'focus:border-orange-500 focus:ring-orange-500'
                    }`}
                  />
                </div>
                <div className="col-span-1 text-right">
                  <span className="text-[10px] font-black text-slate-600 text-center">
                    {calcMbps(timeConfig, useIC).toFixed(1)}
                  </span>
                </div>
              </div>

              <div className="h-px bg-slate-200 mx-4"></div>

              {SHOW_EVENT_CONFIG && (
                <div className="grid grid-cols-12 items-center py-3 px-4 bg-white/50">
                  <div className="col-span-2 flex items-center gap-2">
                    <Zap size={14} className="text-amber-500" />
                    <span className="text-xs font-black text-amber-600 uppercase">Event</span>
                  </div>
                  <div className="col-span-2 px-2">
                    <select
                      className="w-full bg-white border border-slate-200 rounded-md py-1 px-1.5 text-[11px] font-bold text-center"
                      value={eventConfig.codec}
                      onChange={e => setEventConfig({ ...eventConfig, codec: e.target.value })}
                    >
                      <option>H.265</option>
                      <option>H.264</option>
                    </select>
                  </div>
                  <div className="col-span-3 px-2">
                    <select
                      className="w-full bg-white border border-slate-200 rounded-md py-1 px-1.5 text-[11px] font-bold text-center"
                      value={eventConfig.res?.value}
                      onChange={e => {
                        const selected = cameraTypes[camType].find(r => r.value === e.target.value);
                        setEventConfig({ ...eventConfig, res: selected });
                      }}
                    >
                      {cameraTypes[camType]?.map(r => (
                        <option key={r.value} value={r.value}>
                          {r.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="col-span-1 px-2">
                    <select
                      className="w-full bg-white border border-slate-200 rounded-md py-1 px-1.5 text-[11px] font-bold text-center text-center"
                      value={eventConfig.fps}
                      onChange={e => setEventConfig({ ...eventConfig, fps: Number(e.target.value) })}
                    >
                      {getFpsOptions(selectedRecorder).map(fps => (
                        <option key={fps} value={fps}>
                          {fps}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="col-span-2 px-2">
                    <select
                      className="w-full bg-white border border-slate-200 rounded-md py-1 px-1.5 text-[11px] font-bold text-center"
                      value={eventConfig.qual}
                      onChange={e => setEventConfig({ ...eventConfig, qual: e.target.value })}
                    >
                      {Object.keys(QUALITY_MULTIPLIER).map(q => (
                        <option key={q} value={q}>
                          {q}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="col-span-1 px-2">
                    <input
                      type="number"
                      min={0}
                      max={24 - timeConfig.hours}
                      value={eventConfig.hours}
                      onChange={e => {
                        e.target.value = e.target.value.replace(/^0+(?=\d)/, '');
                        const v = Number(e.target.value);
                        setEventConfig({
                          ...eventConfig,
                          hours: Math.min(v, 24 - timeConfig.hours),
                        });
                      }}
                      className="
                        w-full
                        bg-white
                        border border-slate-200
                        rounded-md
                        h-[28px]
                        px-1.5
                        text-[11px]
                        font-bold
                        text-center
                        leading-none
                        focus:outline-none
                        focus:ring-1 focus:ring-blue-500
                      "
                    />
                  </div>
                  <div className="col-span-1 text-right">
                    <span className="text-[10px] font-black text-slate-600">
                      {calcMbps(eventConfig, useIC).toFixed(1)}
                    </span>
                  </div>
                </div>
              )}
              {useDualTrackRecording && (
                <>
                  {/* <div className="h-px bg-slate-200 mx-4"></div> */}

                  <div className="grid grid-cols-12 items-center py-3 px-4 bg-white/50">
                    <div className="col-span-2 flex items-center gap-2">
                      <Layers size={14} className="text-purple-500" />
                      <span className="text-xs font-black text-purple-600 uppercase">LT</span>
                    </div>

                    <div className="col-span-2 px-2">
                      <select
                        className={`w-full bg-white border border-slate-200 rounded-md py-1 px-1.5 text-[11px] font-bold text-center focus:outline-none focus:ring-[0.5px] ${
                          editingId
                            ? 'focus:border-blue-500 focus:ring-blue-500'
                            : 'focus:border-orange-500 focus:ring-orange-500'
                        }`}
                        value={dualConfig.codec}
                        onChange={e => setDualConfig({ ...dualConfig, codec: e.target.value })}
                      >
                        <option>H.265</option>
                        <option>H.264</option>
                      </select>
                    </div>

                    <div className="col-span-3 px-2">
                      <select
                        className={`w-full bg-white border border-slate-200 rounded-md py-1 px-1.5 text-[11px] font-bold text-center focus:outline-none focus:ring-[0.5px] ${
                          editingId
                            ? 'focus:border-blue-500 focus:ring-blue-500'
                            : 'focus:border-orange-500 focus:ring-orange-500'
                        }`}
                        value={dualConfig.res?.value}
                        onChange={e => {
                          const selected = cameraTypes[camType].find(r => r.value === e.target.value);
                          setDualConfig({ ...dualConfig, res: selected });
                        }}
                      >
                        {cameraTypes[camType]?.map(r => {
                          const disabled = !isDualResolutionAllowed(camType, r.value);

                          return (
                            <option key={r.value} value={r.value} disabled={disabled}>
                              {disabled ? `(Not Supported) ${r.label}` : r.label}
                            </option>
                          );
                        })}
                      </select>
                    </div>

                    <div className="col-span-1 px-2">
                      <select
                        className={`w-full bg-white border border-slate-200 rounded-md py-1 px-1.5 text-[11px] font-bold text-center focus:outline-none focus:ring-[0.5px] ${
                          editingId
                            ? 'focus:border-blue-500 focus:ring-blue-500'
                            : 'focus:border-orange-500 focus:ring-orange-500'
                        }`}
                        value={dualConfig.fps}
                        onChange={e => setDualConfig({ ...dualConfig, fps: Number(e.target.value) })}
                      >
                        {getFpsOptions(selectedRecorder).map(fps => (
                          <option key={fps} value={fps}>
                            {fps}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="col-span-2 px-2">
                      <select
                        className={`w-full bg-white border border-slate-200 rounded-md py-1 px-1.5 text-[11px] font-bold text-center focus:outline-none focus:ring-[0.5px] ${
                          editingId
                            ? 'focus:border-blue-500 focus:ring-blue-500'
                            : 'focus:border-orange-500 focus:ring-orange-500'
                        }`}
                        value={dualConfig.qual}
                        onChange={e => setDualConfig({ ...dualConfig, qual: e.target.value })}
                      >
                        {Object.keys(QUALITY_MULTIPLIER).map(q => {
                          return (
                            <option key={q} value={q}>
                              {q}
                            </option>
                          );
                        })}
                      </select>
                    </div>

                    <div className="col-span-1 px-2">
                      <input
                        type="number"
                        min={0}
                        max={24}
                        value={dualConfig.hours}
                        onChange={e => {
                          e.target.value = e.target.value.replace(/^0+(?=\d)/, '');
                          const hours = Math.max(0, Math.min(24, Number(e.target.value)));
                          setDualConfig(prev => ({ ...prev, hours }));
                        }}
                        className={`w-full bg-white border border-slate-200 rounded-md py-1 px-1.5 text-[11px] font-bold text-center focus:outline-none focus:ring-[0.5px] ${
                          editingId
                            ? 'focus:border-blue-500 focus:ring-blue-500'
                            : 'focus:border-orange-500 focus:ring-orange-500'
                        }`}
                      />
                    </div>

                    <div className="col-span-1 text-right">
                      <span className="text-[10px] font-black text-slate-600">
                        {calcMbps(dualConfig, useIC).toFixed(1)}
                      </span>
                    </div>
                  </div>
                </>
              )}
            </div>

            <div className="flex gap-3">
              <button
                onClick={handleAddOrUpdateCamera}
                className={`flex-1 py-3.5 rounded-xl font-black text-xs tracking-widest transition-colors flex items-center justify-center gap-2 uppercase ${
                  editingId
                    ? 'bg-blue-600 hover:bg-blue-700 text-white shadow-lg'
                    : 'bg-orange-100 border border-orange-300 text-orange-800 hover:bg-orange-200'
                }`}
              >
                {editingId ? (
                  <>
                    <Save size={16} /> Update Group
                  </>
                ) : (
                  <>
                    <Plus size={16} /> Add to list
                  </>
                )}
              </button>
              {editingId && (
                <button
                  onClick={resetInputForm}
                  className="px-6 bg-slate-100 hover:bg-slate-200 text-slate-600 rounded-xl font-black text-xs uppercase transition-all"
                >
                  Cancel
                </button>
              )}
            </div>
          </section>

          {/* Deployed Groups Section */}
          <section className="bg-white rounded-2xl shadow-sm border-2 border-orange-300 overflow-hidden ">
            <div className="px-6 py-3 border-b border-slate-100 flex items-center justify-between bg-[#F58026]">
              <span className="text-[9px] font-black uppercase tracking-widest text-white">Deployed Groups</span>

              <div className="flex items-center gap-2 text-[10px] font-black">
                <span className="text-white">{cameras.length} Groups</span>
                <span className="text-white">·</span>
                <span className="text-white">
                  {totals.totalDailyGB.toFixed(1)} GB
                  <span className="text-[8px] text-white font-bold ml-1">/ Day</span>
                </span>
              </div>
            </div>

            <div
              ref={deployedGroupsRef}
              className={`divide-y divide-slate-50 max-h-[400px] ${editingId ? 'overflow-hidden' : 'overflow-y-auto'}`}
            >
              {cameras.map(c => {
                const tMbps = calcGroupMbps({
                  ...c.time,
                  type: c.type,
                  useIC: c.useIC,
                });

                const eMbps = calcGroupMbps({
                  ...c.event,
                  type: c.type,
                  useIC: c.useIC,
                });
                const dMbps =
                  c.useDualTrackRecording && c.dual ? calcGroupMbps({ ...c.dual, type: c.type, useIC: c.useIC }) : 0;

                const dailyGB =
                  ((tMbps * 3600 * c.time.hours + eMbps * 3600 * c.event.hours + dMbps * 3600 * (c.dual?.hours || 0)) *
                    c.qty) /
                  8 /
                  1024;
                const isEditing = editingId === c.id;

                return (
                  <div
                    key={c.id}
                    className={`px-6 py-4 flex items-center justify-between transition-colors ${
                      editingId ? '' : 'hover:bg-slate-50'
                    } ${isEditing ? 'bg-blue-100 shadow-[-4px_0_0_0_#3b82f6_inset]' : ''}`}
                  >
                    <div className="flex items-center gap-4">
                      <div
                        className={`w-9 h-9 rounded-lg flex items-center justify-center ${isEditing ? 'bg-blue-100 text-blue-600' : 'bg-slate-100 text-slate-400'}`}
                      >
                        <Layers size={18} />
                      </div>
                      <div>
                        <p className="text-xs font-black text-slate-800">
                          {c.title && <span className="text-slate-900 mr-1">{c.title}</span>}

                          <span className="text-blue-900 ml-6">
                            {c.type} × {c.qty}
                          </span>

                          <span className="text-[11px] text-slate-800 ml-2">({c.sceneLabel})</span>

                          {c.useIC && (
                            <span className="text-[9px] font-bold text-orange-600 mt-0.5">- Use Intelligent Codec</span>
                          )}
                        </p>
                        <div className="mt-2 border border-slate-100 rounded-lg bg-slate-50 px-3 py-2">
                          {/* Header */}
                          <div className="grid grid-cols-12 text-[8px] font-black text-slate-400 uppercase mb-1">
                            <div className="col-span-1">Rec</div>
                            <div className="col-span-2 text-center">Codec</div>
                            <div className="col-span-3">Resolution</div>
                            <div className="col-span-1 text-center">FPS</div>
                            <div className="col-span-2 text-center">Quality</div>
                            <div className="col-span-1 text-center">Hours</div>
                            <div className="col-span-2 text-right">Mbps</div>
                          </div>

                          <SummaryRow
                            label="HQ"
                            icon={<Clock size={10} />}
                            color="text-blue-500"
                            cfg={c.time}
                            mbps={tMbps}
                          />

                          {SHOW_EVENT_CONFIG && (
                            <SummaryRow
                              label="EVENT"
                              icon={<Zap size={10} />}
                              color="text-amber-500"
                              cfg={c.event}
                              mbps={eMbps}
                            />
                          )}
                          {c.useDualTrackRecording && (
                            <SummaryRow
                              label="LT"
                              icon={<Layers size={10} />}
                              color="text-purple-500"
                              cfg={c.dual}
                              mbps={dMbps}
                            />
                          )}
                        </div>
                      </div>
                    </div>
                    <div className="flex items-center gap-3">
                      <div className="text-right mr-3">
                        <p className="text-sm font-black text-slate-700">{dailyGB.toFixed(1)} GB</p>
                        <p className="text-[8px] font-bold text-slate-300 uppercase">Per Day</p>
                      </div>

                      <button
                        onClick={() => handleEdit(c)}
                        disabled={!!editingId}
                        className={`p-1.5 rounded-md transition-all ${
                          editingId
                            ? 'text-slate-200 cursor-not-allowed'
                            : 'text-slate-300 hover:text-blue-500 hover:bg-blue-50'
                        }`}
                        title="Edit"
                      >
                        <Edit2 size={14} />
                      </button>

                      <button
                        onClick={() => setCameras(cameras.filter(item => item.id !== c.id))}
                        disabled={!!editingId}
                        className={`p-1.5 rounded-md transition-all ${
                          editingId
                            ? 'text-slate-200 cursor-not-allowed'
                            : 'text-slate-300 hover:text-rose-500 hover:bg-rose-50'
                        }`}
                        title="Delete"
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                  </div>
                );
              })}
              {cameras.length === 0 && (
                <div className="py-12 text-center text-slate-300">
                  <Monitor size={48} className="mx-auto mb-2 opacity-20" />
                  <p className="text-[10px] font-bold uppercase tracking-widest">No cameras added</p>
                </div>
              )}
            </div>
          </section>
        </div>
      </main>
    </div>
  );
}
