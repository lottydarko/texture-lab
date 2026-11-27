import React, { useEffect, useRef, useState } from 'react';
import {
  Camera,
  ChevronDown,
  ChevronUp,
  Layers,
  Moon,
  Sun,
  X,
} from 'lucide-react';
import {
  DistrictFacadeFamily,
  DistrictId,
  KALUGA_DISTRICTS,
  ReservedSignageKind,
  TextureLibrary,
  TextureLibraryStats,
  WearLayerKind,
} from './sim/textures';
import {
  CameraPresetId,
  TextureLabController,
  TimeOfDay,
  WearControlsState,
  WindowMode,
} from './lab/TextureLabScene';

const WEAR_ITEMS: Array<{ kind: WearLayerKind; label: string }> = [
  { kind: 'grime', label: 'Grime' },
  { kind: 'streaks', label: 'Streaks' },
  { kind: 'patching', label: 'Patching' },
  { kind: 'peeling', label: 'Peeling' },
];

const SIGNAGE_KEYS: ReservedSignageKind[] = [
  'billboardStandard',
  'billboardWide',
  'marqueeStrip',
  'bladeVertical',
  'posterPortrait',
];

function formatMB(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * Renders a 2x2 tiled preview of a procedural CanvasTexture so seamless wrapping
 * can be visually verified across UV boundaries.
 */
function TiledTexturePreview({
  source,
  tileX = 2,
  tileY = 2,
  width = 160,
  height = 160,
  checkerBg = false,
}: {
  source: HTMLCanvasElement;
  tileX?: number;
  tileY?: number;
  width?: number;
  height?: number;
  checkerBg?: boolean;
}) {
  const ref = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.clearRect(0, 0, width, height);
    if (checkerBg) {
      const sq = 12;
      for (let y = 0; y < height; y += sq) {
        for (let x = 0; x < width; x += sq) {
          ctx.fillStyle = ((x + y) / sq) % 2 === 0 ? '#1b222c' : '#26303d';
          ctx.fillRect(x, y, sq, sq);
        }
      }
    }

    const cw = width / tileX;
    const ch = height / tileY;
    for (let ty = 0; ty < tileY; ty++) {
      for (let tx = 0; tx < tileX; tx++) {
        ctx.drawImage(source, tx * cw, ty * ch, cw, ch);
      }
    }
  }, [source, tileX, tileY, width, height, checkerBg]);

  return (
    <canvas
      ref={ref}
      width={width}
      height={height}
      className="block w-full h-auto rounded border border-white/10"
    />
  );
}

export default function App() {
  const canvasMountRef = useRef<HTMLDivElement | null>(null);
  const controllerRef = useRef<TextureLabController | null>(null);
  const libraryRef = useRef<TextureLibrary | null>(null);

  const [stats, setStats] = useState<TextureLibraryStats | null>(null);
  const [preset, setPreset] = useState<CameraPresetId>('street');
  const [timeOfDay, setTimeOfDay] = useState<TimeOfDay>('day');
  const [windowMode, setWindowMode] = useState<WindowMode>('auto');
  const [wear, setWear] = useState<WearControlsState>({
    useDistrictDefaults: true,
    grime: true,
    streaks: true,
    patching: false,
    peeling: false,
  });
  const [dockCollapsed, setDockCollapsed] = useState(false);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [sheetDistrict, setSheetDistrict] = useState<DistrictId>('D1');

  useEffect(() => {
    const mountEl = canvasMountRef.current;
    if (!mountEl) return;

    const ctrl = new TextureLabController(mountEl, {
      onReady: (lib, libStats) => {
        libraryRef.current = lib;
        setStats(libStats);
      },
    });
    controllerRef.current = ctrl;

    return () => {
      ctrl.dispose();
      controllerRef.current = null;
      libraryRef.current = null;
    };
  }, []);

  // Keyboard shortcuts: H toggles dock, N toggles Day/Night, 1-8 jump districts, 0 street overview
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) {
        return;
      }
      const key = e.key.toLowerCase();
      if (key === 'h') {
        setDockCollapsed((prev) => !prev);
      } else if (key === 'n') {
        setTimeOfDay((prev) => {
          const next: TimeOfDay = prev === 'day' ? 'night' : 'day';
          controllerRef.current?.setTimeOfDay(next);
          return next;
        });
      } else if (key === '0') {
        handlePreset('street');
      } else if (key >= '1' && key <= '8') {
        const idx = Number(key) - 1;
        const dId = KALUGA_DISTRICTS[idx];
        if (dId) handlePreset(dId);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const handlePreset = (next: CameraPresetId) => {
    setPreset(next);
    if (KALUGA_DISTRICTS.includes(next as DistrictId)) {
      setSheetDistrict(next as DistrictId);
    }
    controllerRef.current?.focusPreset(next);
  };

  const handleTimeToggle = (next: TimeOfDay) => {
    setTimeOfDay(next);
    controllerRef.current?.setTimeOfDay(next);
  };

  const handleWindowMode = (next: WindowMode) => {
    setWindowMode(next);
    controllerRef.current?.setWindowMode(next);
  };

  const handleWearModeDefault = () => {
    const next: WearControlsState = { ...wear, useDistrictDefaults: true };
    setWear(next);
    controllerRef.current?.setWearState(next);
  };

  const handleWearClear = () => {
    const next: WearControlsState = {
      useDistrictDefaults: false,
      grime: false,
      streaks: false,
      patching: false,
      peeling: false,
    };
    setWear(next);
    controllerRef.current?.setWearState(next);
  };

  const handleWearToggle = (kind: WearLayerKind) => {
    const next: WearControlsState = {
      ...wear,
      useDistrictDefaults: false,
      [kind]: wear.useDistrictDefaults ? true : !wear[kind],
    };
    setWear(next);
    controllerRef.current?.setWearState(next);
  };

  const handleCaptureStill = () => {
    const dataUrl = controllerRef.current?.captureStill();
    if (!dataUrl) return;
    const link = document.createElement('a');
    link.href = dataUrl;
    link.download = `kaluga-2059-${preset.toLowerCase()}-${timeOfDay}.png`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const activeDistrictFamily: DistrictFacadeFamily | null =
    libraryRef.current && KALUGA_DISTRICTS.includes(preset as DistrictId)
      ? libraryRef.current.districtFamilies[preset as DistrictId]
      : null;

  const sheetFamily: DistrictFacadeFamily | null = libraryRef.current
    ? libraryRef.current.districtFamilies[sheetDistrict]
    : null;

  return (
    <div className="relative w-screen h-screen overflow-hidden bg-[#0b1016] text-slate-100 select-none">
      {/* Isolated full-viewport WebGL Canvas mount */}
      <div ref={canvasMountRef} className="absolute inset-0 w-full h-full" />

      {/* Minimal Top-Left Title & Material Context Badge (no backdrop-blur over WebGL) */}
      <div className="pointer-events-none fixed top-4 left-5 z-10 flex flex-col gap-1.5 max-w-md">
        <div className="pointer-events-auto inline-flex flex-col gap-1 rounded-lg bg-[#0c1118]/90 border border-white/10 px-4 py-2.5 shadow-lg">
          <div className="flex items-baseline justify-between gap-4">
            <h1 className="font-display text-sm font-semibold tracking-wider text-slate-100 whitespace-nowrap">
              ARCHIVE 2059 · Kaluga Texture Lab
            </h1>
            {stats && (
              <span className="font-mono-tabular text-[11px] text-slate-400 whitespace-nowrap">
                {stats.newTextureCount} new · {formatMB(stats.estimatedTotalGpuBytes)}
              </span>
            )}
          </div>

          {activeDistrictFamily ? (
            <div className="flex flex-col gap-0.5 pt-0.5 border-t border-white/10">
              <div className="flex items-center gap-2 text-xs text-slate-200">
                <span
                  className="inline-block w-2 h-2 rounded-xs shrink-0"
                  style={{ backgroundColor: activeDistrictFamily.accentHex }}
                />
                <span className="font-semibold">{activeDistrictFamily.id}</span>
                <span className="text-slate-400" aria-hidden="true">
                  ·
                </span>
                <span>{activeDistrictFamily.name}</span>
              </div>
              <p className="text-[11px] leading-snug text-slate-300">
                {activeDistrictFamily.materialLanguage}
              </p>
              <p className="text-[11px] leading-snug text-slate-400">
                {activeDistrictFamily.eraNote}
              </p>
            </div>
          ) : (
            <div className="flex items-center gap-2 text-[11px] text-slate-400">
              <span>{preset === 'signage' ? 'Reserved Ad Signage Slots' : '8 District Families Side-by-Side'}</span>
              <span aria-hidden="true">·</span>
              <span>Drag to orbit · Scroll to zoom</span>
            </div>
          )}
        </div>
      </div>

      {/* Collapsible Unified Bottom-Center Control Dock */}
      <div className="fixed bottom-4 left-1/2 -translate-x-1/2 z-20 flex flex-col items-center w-[min(960px,95vw)] pointer-events-none">
        <button
          type="button"
          onClick={() => setDockCollapsed((c) => !c)}
          className="pointer-events-auto mb-1.5 inline-flex items-center gap-1.5 rounded-md bg-[#0c1118]/92 border border-white/12 px-3 py-1 text-[11px] font-medium text-slate-300 hover:text-white hover:border-white/25 transition-colors cursor-pointer whitespace-nowrap"
          title="Toggle Controls (H)"
        >
          {dockCollapsed ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
          <span>{dockCollapsed ? 'Show Controls' : 'Hide Controls'}</span>
        </button>

        {!dockCollapsed && (
          <div className="pointer-events-auto w-full rounded-xl bg-[#0c1118]/94 border border-white/12 px-3.5 py-2.5 shadow-2xl flex flex-col gap-2">
            {/* Row 1: Camera Presets (Street + 8 Districts + Reserved Signage) */}
            <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
              <span className="text-[11px] font-medium text-slate-400 pr-1.5 shrink-0">View</span>
              <button
                type="button"
                onClick={() => handlePreset('street')}
                className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  preset === 'street'
                    ? 'bg-slate-100 text-slate-950'
                    : 'bg-white/6 text-slate-300 hover:bg-white/12 hover:text-white'
                }`}
              >
                Street (All 8)
              </button>
              {KALUGA_DISTRICTS.map((dId) => (
                <button
                  key={dId}
                  type="button"
                  onClick={() => handlePreset(dId)}
                  className={`px-2.5 py-1 text-xs font-mono-tabular font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    preset === dId
                      ? 'bg-amber-400 text-slate-950'
                      : 'bg-white/6 text-slate-300 hover:bg-white/12 hover:text-white'
                  }`}
                >
                  {dId}
                </button>
              ))}
              <button
                type="button"
                onClick={() => handlePreset('signage')}
                className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  preset === 'signage'
                    ? 'bg-sky-300 text-slate-950'
                    : 'bg-white/6 text-slate-300 hover:bg-white/12 hover:text-white'
                }`}
              >
                Signage
              </button>
            </div>

            {/* Row 2: Lighting, Windows, Wear Layers & Proof Tools */}
            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-white/10">
              {/* Day / Night & Windows */}
              <div className="flex items-center gap-3">
                <div className="inline-flex items-center rounded-md bg-white/6 p-0.5">
                  <button
                    type="button"
                    onClick={() => handleTimeToggle('day')}
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded transition-colors cursor-pointer whitespace-nowrap ${
                      timeOfDay === 'day'
                        ? 'bg-slate-100 text-slate-950'
                        : 'text-slate-300 hover:text-white'
                    }`}
                  >
                    <Sun className="w-3.5 h-3.5" />
                    <span>Day</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleTimeToggle('night')}
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded transition-colors cursor-pointer whitespace-nowrap ${
                      timeOfDay === 'night'
                        ? 'bg-indigo-400 text-slate-950'
                        : 'text-slate-300 hover:text-white'
                    }`}
                  >
                    <Moon className="w-3.5 h-3.5" />
                    <span>Night</span>
                  </button>
                </div>

                <div className="inline-flex items-center gap-1 text-xs">
                  <span className="text-[11px] text-slate-400 pr-0.5">Windows</span>
                  {(['auto', 'lit', 'unlit'] as WindowMode[]).map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => handleWindowMode(m)}
                      className={`px-2 py-1 text-[11px] font-medium rounded transition-colors cursor-pointer whitespace-nowrap capitalize ${
                        windowMode === m
                          ? 'bg-slate-200 text-slate-950'
                          : 'bg-white/6 text-slate-300 hover:bg-white/12'
                      }`}
                    >
                      {m}
                    </button>
                  ))}
                </div>
              </div>

              {/* Shared Wear Overlay Controls */}
              <div className="flex items-center gap-1">
                <span className="text-[11px] text-slate-400 pr-1">Wear</span>
                <button
                  type="button"
                  onClick={handleWearModeDefault}
                  className={`px-2 py-1 text-[11px] font-medium rounded transition-colors cursor-pointer whitespace-nowrap ${
                    wear.useDistrictDefaults
                      ? 'bg-amber-400/90 text-slate-950'
                      : 'bg-white/6 text-slate-300 hover:bg-white/12'
                  }`}
                >
                  District
                </button>
                <button
                  type="button"
                  onClick={handleWearClear}
                  className={`px-2 py-1 text-[11px] font-medium rounded transition-colors cursor-pointer whitespace-nowrap ${
                    !wear.useDistrictDefaults &&
                    !wear.grime &&
                    !wear.streaks &&
                    !wear.patching &&
                    !wear.peeling
                      ? 'bg-slate-200 text-slate-950'
                      : 'bg-white/6 text-slate-300 hover:bg-white/12'
                  }`}
                >
                  Clean
                </button>
                {WEAR_ITEMS.map((item) => {
                  const active = !wear.useDistrictDefaults && wear[item.kind];
                  return (
                    <button
                      key={item.kind}
                      type="button"
                      onClick={() => handleWearToggle(item.kind)}
                      className={`px-2 py-1 text-[11px] font-medium rounded transition-colors cursor-pointer whitespace-nowrap ${
                        active
                          ? 'bg-slate-100 text-slate-950'
                          : 'bg-white/6 text-slate-300 hover:bg-white/12'
                      }`}
                    >
                      {item.label}
                    </button>
                  );
                })}
              </div>

              {/* Proof Still Export & Texture Sheet Inspector */}
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={handleCaptureStill}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded-md bg-white/8 text-slate-200 hover:bg-white/16 transition-colors cursor-pointer whitespace-nowrap"
                >
                  <Camera className="w-3.5 h-3.5" />
                  <span>Capture PNG</span>
                </button>
                <button
                  type="button"
                  onClick={() => setSheetOpen(true)}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded-md bg-amber-400/18 text-amber-200 border border-amber-400/30 hover:bg-amber-400/28 transition-colors cursor-pointer whitespace-nowrap"
                >
                  <Layers className="w-3.5 h-3.5" />
                  <span>Sheet & Report</span>
                </button>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Texture Sheet & 3-Line Report Inspector Modal */}
      {sheetOpen && libraryRef.current && stats && sheetFamily && (
        <div className="fixed inset-0 z-30 flex items-center justify-center bg-[#06090e]/85 p-4">
          <div className="w-full max-w-4xl max-h-[88vh] overflow-y-auto rounded-xl bg-[#0e141d] border border-white/12 p-5 shadow-2xl flex flex-col gap-4">
            <div className="flex items-center justify-between border-b border-white/10 pb-3">
              <div>
                <h2 className="font-display text-base font-semibold text-white">
                  Kaluga 2059 Procedural Texture Engine — Sheet & Report
                </h2>
                <p className="text-xs text-slate-400 mt-0.5">
                  2×2 tiled canvas verification · 100% procedural CanvasTexture · zero external assets
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSheetOpen(false)}
                className="p-1.5 rounded-md bg-white/6 text-slate-300 hover:bg-white/14 hover:text-white cursor-pointer"
                aria-label="Close inspector"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Required 3-Line Engine Report */}
            <div className="rounded-lg bg-[#090d14] border border-white/10 px-4 py-3 font-mono-tabular text-xs leading-relaxed text-slate-200 space-y-1">
              <div>
                <span className="text-slate-400">1. New texture count: </span>
                <span className="text-amber-300 font-semibold">{stats.newTextureCount}</span>
                <span className="text-slate-400">
                  {' '}
                  (8 districts × 16 maps + 4 shared wear × 2 + 5 reserved signage × 2; full library total:{' '}
                  {stats.totalTextureCount})
                </span>
              </div>
              <div>
                <span className="text-slate-400">2. Estimated GPU memory (full library): </span>
                <span className="text-sky-300 font-semibold">
                  {formatMB(stats.estimatedTotalGpuBytes)}
                </span>
                <span className="text-slate-400">
                  {' '}
                  (RGBA8 + mipmaps · new Kaluga engine: {formatMB(stats.estimatedNewGpuBytes)} · legacy:{' '}
                  {formatMB(stats.estimatedLegacyGpuBytes)})
                </span>
              </div>
              <div>
                <span className="text-slate-400">3. Tiling method: </span>
                <span className="text-emerald-300">{stats.tilingMethod}</span>
              </div>
            </div>

            {/* District Family 2x2 Seamless Tile Swatches */}
            <div className="flex flex-col gap-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-semibold text-slate-200">
                  District Facade Family (2×2 Seamless Tile Check)
                </span>
                <div className="flex items-center gap-1">
                  {KALUGA_DISTRICTS.map((dId) => (
                    <button
                      key={dId}
                      type="button"
                      onClick={() => setSheetDistrict(dId)}
                      className={`px-2 py-0.5 text-[11px] font-mono-tabular rounded cursor-pointer ${
                        sheetDistrict === dId
                          ? 'bg-amber-400 text-slate-950 font-semibold'
                          : 'bg-white/6 text-slate-300 hover:bg-white/12'
                      }`}
                    >
                      {dId}
                    </button>
                  ))}
                </div>
              </div>

              <div className="text-xs text-slate-400">
                {sheetFamily.id} · {sheetFamily.name} — {sheetFamily.materialLanguage}
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
                <div className="flex flex-col gap-1">
                  <TiledTexturePreview
                    source={sheetFamily.baseWall.map.image as HTMLCanvasElement}
                    tileX={2}
                    tileY={2}
                  />
                  <span className="text-[11px] text-slate-400">Base Wall (2×2)</span>
                </div>
                <div className="flex flex-col gap-1">
                  <TiledTexturePreview
                    source={sheetFamily.windowGrid.litMap.image as HTMLCanvasElement}
                    tileX={2}
                    tileY={2}
                  />
                  <span className="text-[11px] text-slate-400">Windows Lit (2×2)</span>
                </div>
                <div className="flex flex-col gap-1">
                  <TiledTexturePreview
                    source={sheetFamily.windowGrid.unlitMap.image as HTMLCanvasElement}
                    tileX={2}
                    tileY={2}
                  />
                  <span className="text-[11px] text-slate-400">Windows Unlit (2×2)</span>
                </div>
                <div className="flex flex-col gap-1">
                  <TiledTexturePreview
                    source={sheetFamily.windowGrid.emissiveMap.image as HTMLCanvasElement}
                    tileX={2}
                    tileY={2}
                  />
                  <span className="text-[11px] text-slate-400">Night Emissive (2×2)</span>
                </div>
                <div className="flex flex-col gap-1">
                  <TiledTexturePreview
                    source={sheetFamily.groundFloor.map.image as HTMLCanvasElement}
                    tileX={2}
                    tileY={1}
                    height={110}
                  />
                  <TiledTexturePreview
                    source={sheetFamily.roofline.map.image as HTMLCanvasElement}
                    tileX={2}
                    tileY={1}
                    height={46}
                  />
                  <span className="text-[11px] text-slate-400">Ground & Parapet</span>
                </div>
              </div>
            </div>

            {/* Shared Wear Layers */}
            <div className="flex flex-col gap-2">
              <span className="text-xs font-semibold text-slate-200">
                Shared Wear Overlay Layers (Alpha-Ready, Seamless 2×2)
              </span>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                {WEAR_ITEMS.map((item) => (
                  <div key={item.kind} className="flex flex-col gap-1">
                    <TiledTexturePreview
                      source={libraryRef.current!.wearLayers[item.kind].map.image as HTMLCanvasElement}
                      tileX={2}
                      tileY={2}
                      checkerBg
                    />
                    <span className="text-[11px] text-slate-400">
                      {libraryRef.current!.wearLayers[item.kind].label}
                    </span>
                  </div>
                ))}
              </div>
            </div>

            {/* Reserved Blank Signage Panels */}
            <div className="flex flex-col gap-2">
              <span className="text-xs font-semibold text-slate-200">
                Reserved Ad Signage Panels (Blank, Emissive-Ready)
              </span>
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 items-end">
                {SIGNAGE_KEYS.map((k) => {
                  const p = libraryRef.current!.reservedSignage[k];
                  return (
                    <div key={k} className="flex flex-col gap-1">
                      <TiledTexturePreview
                        source={p.map.image as HTMLCanvasElement}
                        tileX={1}
                        tileY={1}
                        width={160}
                        height={Math.max(48, Math.min(160, Math.round((160 * p.texHeight) / p.texWidth)))}
                      />
                      <span className="text-[11px] text-slate-400 leading-tight">{p.label}</span>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
