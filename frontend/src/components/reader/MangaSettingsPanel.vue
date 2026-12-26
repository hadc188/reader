<template>
  <aside class="manga-settings" role="dialog" aria-label="漫画阅读设置" @click.stop>
    <header class="settings-header">
      <div>
        <strong>漫画设置</strong>
        <span>调整画面显示与阅读舒适度</span>
      </div>
      <button type="button" aria-label="关闭设置" title="关闭" @click="$emit('close')">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" /></svg>
      </button>
    </header>

    <div class="settings-body">
      <section class="setting-section">
        <div class="setting-title">
          <span>图片宽度</span>
          <small v-if="settings.widthMode === 'natural'">原始像素，不放大</small>
          <small v-else-if="settings.widthMode === 'fit'">铺满阅读区域</small>
          <small v-else>{{ settings.widthPercent }}%</small>
        </div>
        <div class="width-options">
          <button
            v-for="option in widthOptions"
            :key="option.value"
            type="button"
            :class="{ active: settings.widthMode === option.value }"
            @click="update('widthMode', option.value)"
          >
            <strong>{{ option.label }}</strong>
            <small>{{ option.hint }}</small>
          </button>
        </div>
        <div v-if="settings.widthMode === 'custom'" class="range-row custom-scale">
          <span>缩放</span>
          <input
            :value="settings.widthPercent"
            type="range"
            min="50"
            max="180"
            step="5"
            aria-label="图片缩放比例"
            @input="updateNumber('widthPercent', $event)"
          >
          <output>{{ settings.widthPercent }}%</output>
        </div>
      </section>

      <section class="setting-section">
        <div class="setting-title">
          <span>页面间距</span>
          <output>{{ settings.pageGap }} px</output>
        </div>
        <input
          class="wide-range"
          :value="settings.pageGap"
          type="range"
          min="0"
          max="32"
          step="2"
          aria-label="漫画页面间距"
          @input="updateNumber('pageGap', $event)"
        >
      </section>

      <section class="setting-section">
        <div class="setting-title"><span>背景颜色</span></div>
        <div class="background-options">
          <button
            v-for="color in MANGA_BACKGROUNDS"
            :key="color.value"
            type="button"
            :class="{ active: settings.backgroundColor === color.value }"
            :title="color.label"
            :aria-label="color.label"
            :aria-pressed="settings.backgroundColor === color.value"
            @click="update('backgroundColor', color.value)"
          >
            <i :style="{ background: color.value }" />
            <span>{{ color.label }}</span>
          </button>
        </div>
      </section>

      <section class="setting-section">
        <div class="switch-row">
          <div>
            <span>灰度漫画</span>
            <small>去除图片原有色彩</small>
          </div>
          <button
            class="switch"
            type="button"
            role="switch"
            :aria-checked="settings.grayscale"
            :class="{ active: settings.grayscale }"
            @click="update('grayscale', !settings.grayscale)"
          >
            <i />
          </button>
        </div>
      </section>

      <section class="setting-section">
        <div class="setting-title">
          <span>图片亮度</span>
          <output>{{ settings.brightness }}%</output>
        </div>
        <input
          class="wide-range"
          :value="settings.brightness"
          type="range"
          min="70"
          max="130"
          step="5"
          aria-label="漫画图片亮度"
          @input="updateNumber('brightness', $event)"
        >
      </section>

      <button class="reset-button" type="button" @click="$emit('reset')">恢复默认设置</button>
    </div>
  </aside>
</template>

<script setup lang="ts">
import {
  MANGA_BACKGROUNDS,
  type MangaReaderSettings,
  type MangaWidthMode,
} from '../../utils/mangaReaderSettings'

defineProps<{
  settings: MangaReaderSettings
}>()

const emit = defineEmits<{
  close: []
  reset: []
  update: [patch: Partial<MangaReaderSettings>]
}>()

const widthOptions: Array<{ value: MangaWidthMode; label: string; hint: string }> = [
  { value: 'natural', label: '原始', hint: '清晰不放大' },
  { value: 'fit', label: '适应', hint: '铺满画面' },
  { value: 'custom', label: '自定义', hint: '手动缩放' },
]

function update<K extends keyof MangaReaderSettings>(
  key: K,
  value: MangaReaderSettings[K],
) {
  emit('update', { [key]: value } as Pick<MangaReaderSettings, K>)
}

function updateNumber(
  key: 'widthPercent' | 'pageGap' | 'brightness',
  event: Event,
) {
  const value = Number((event.target as HTMLInputElement | null)?.value)
  if (Number.isFinite(value)) update(key, value)
}
</script>

<style scoped>
.manga-settings {
  position: absolute;
  z-index: 42;
  top: calc(58px + var(--safe-area-top));
  right: calc(12px + var(--safe-area-right));
  width: min(350px, calc(100% - 24px));
  max-height: calc(100% - 76px - var(--safe-area-top));
  display: flex;
  flex-direction: column;
  overflow: hidden;
  border: 1px solid rgba(255, 255, 255, .1);
  border-radius: 18px;
  background: #17191d;
  color: #eef0f3;
  box-shadow: 0 18px 56px rgba(0, 0, 0, .46);
}
.settings-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 16px 14px 14px 18px;
  border-bottom: 1px solid rgba(255, 255, 255, .07);
}
.settings-header > div {
  min-width: 0;
  display: grid;
  gap: 3px;
}
.settings-header strong { font-size: 15px; font-weight: 650; }
.settings-header span { color: #8f959f; font-size: 11px; }
.settings-header button {
  width: 34px;
  height: 34px;
  flex: 0 0 auto;
  display: grid;
  place-items: center;
  padding: 0;
  border: 0;
  border-radius: 10px;
  background: transparent;
  color: #b8bdc5;
  cursor: pointer;
}
.settings-header button:hover { background: rgba(255, 255, 255, .08); color: #fff; }
.settings-header svg {
  width: 18px;
  height: 18px;
  fill: none;
  stroke: currentColor;
  stroke-linecap: round;
  stroke-width: 1.8;
}
.settings-body {
  overflow-y: auto;
  padding: 4px 18px 18px;
  scrollbar-width: thin;
  scrollbar-color: #444a52 transparent;
}
.setting-section {
  padding: 15px 0;
  border-bottom: 1px solid rgba(255, 255, 255, .06);
}
.setting-title {
  min-height: 20px;
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 10px;
  color: #e6e8ec;
  font-size: 13px;
  font-weight: 550;
}
.setting-title small,
.setting-title output {
  color: #969ca5;
  font-size: 11px;
  font-weight: 400;
  font-variant-numeric: tabular-nums;
}
.width-options {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 7px;
}
.width-options button {
  min-width: 0;
  display: grid;
  gap: 3px;
  padding: 9px 4px 8px;
  border: 1px solid rgba(255, 255, 255, .08);
  border-radius: 10px;
  background: rgba(255, 255, 255, .035);
  color: #bfc4cc;
  cursor: pointer;
}
.width-options button:hover { background: rgba(255, 255, 255, .065); }
.width-options button.active {
  border-color: rgba(255, 255, 255, .27);
  background: rgba(255, 255, 255, .11);
  color: #fff;
}
.width-options strong { font-size: 12px; font-weight: 600; }
.width-options small { overflow: hidden; color: #878e98; font-size: 9px; text-overflow: ellipsis; white-space: nowrap; }
.width-options button.active small { color: #b7bdc6; }
.range-row {
  display: grid;
  grid-template-columns: auto 1fr auto;
  align-items: center;
  gap: 10px;
  color: #a2a8b1;
  font-size: 11px;
}
.custom-scale { margin-top: 12px; }
.range-row output { min-width: 38px; color: #e5e7eb; text-align: right; font-variant-numeric: tabular-nums; }
input[type='range'] {
  min-width: 0;
  height: 18px;
  margin: 0;
  accent-color: #f0f2f4;
  cursor: pointer;
}
.wide-range { width: 100%; }
.background-options {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 7px;
}
.background-options button {
  min-width: 0;
  display: grid;
  justify-items: center;
  gap: 6px;
  padding: 7px 2px 5px;
  border: 1px solid transparent;
  border-radius: 10px;
  background: transparent;
  color: #8e949d;
  font-size: 10px;
  cursor: pointer;
}
.background-options button:hover { background: rgba(255, 255, 255, .05); }
.background-options button.active {
  border-color: rgba(255, 255, 255, .22);
  background: rgba(255, 255, 255, .08);
  color: #fff;
}
.background-options i {
  width: 29px;
  height: 29px;
  box-sizing: border-box;
  border: 1px solid rgba(255, 255, 255, .2);
  border-radius: 50%;
  box-shadow: inset 0 0 0 2px rgba(0, 0, 0, .12);
}
.switch-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 18px;
}
.switch-row > div { display: grid; gap: 3px; }
.switch-row span { color: #e6e8ec; font-size: 13px; font-weight: 550; }
.switch-row small { color: #8b929c; font-size: 11px; }
.switch {
  position: relative;
  width: 42px;
  height: 24px;
  flex: 0 0 auto;
  padding: 0;
  border: 0;
  border-radius: 999px;
  background: #3b4048;
  cursor: pointer;
  transition: background .16s ease;
}
.switch i {
  position: absolute;
  top: 3px;
  left: 3px;
  width: 18px;
  height: 18px;
  border-radius: 50%;
  background: #bfc4cb;
  transition: transform .16s ease, background .16s ease;
}
.switch.active { background: #e7e9ec; }
.switch.active i { transform: translateX(18px); background: #202328; }
.reset-button {
  width: 100%;
  min-height: 38px;
  margin-top: 16px;
  border: 1px solid rgba(255, 255, 255, .09);
  border-radius: 11px;
  background: rgba(255, 255, 255, .035);
  color: #aeb4bd;
  font-size: 12px;
  cursor: pointer;
}
.reset-button:hover { background: rgba(255, 255, 255, .07); color: #f3f4f6; }

@media (max-width: 560px) {
  .manga-settings {
    top: auto;
    right: 8px;
    bottom: calc(8px + var(--safe-area-bottom));
    left: 8px;
    width: auto;
    max-height: min(76%, 650px);
    border-radius: 20px;
  }
}
</style>
