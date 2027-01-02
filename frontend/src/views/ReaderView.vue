<template>
  <div
    class="reader-view"
    :class="{
      'disable-system-callout': disableSystemCallout,
      'reading-epub': isLocalEpubBook(store.book),
      'initial-landing-pending': !initialLandingSettled,
    }"
    :style="{
      color: effectiveFontColor,
      colorScheme: readerColorScheme,
      fontFamily: currentFontFamily,
      '--color-primary': '#c97f3a',
      '--reader-selection-bg': theme.fontColor,
      '--reader-selection-color': selectionTextColor,
      '--reader-text-opacity': String(effectiveTextOpacity),
      '--reader-text-color': effectiveFontColor,
    }"
    @click="handleBackgroundClick"
    @pointermove="handleReaderPointerMove"
    @pointerleave="handleReaderPointerLeave"
    @contextmenu.prevent="handleContextMenu"
  >
    <!-- 章节加载阶段：Teleport 到 body，避免被阅读容器的层叠/定位影响 -->
    <Teleport to="body">
      <Transition name="fade">
        <div
          v-if="loadStageText"
          class="chapter-loading-stage"
          :style="{ background: chromeTheme.popup, color: chromeTheme.fontColor }"
        >
          <span class="chapter-loading-spinner" aria-hidden="true"></span>
          <span>{{ loadStageText }}</span>
        </div>
      </Transition>
    </Teleport>

    <!-- Left Drawer Panels -->
    <Teleport to="body">
      <Transition name="fade">
        <div v-if="store.activePanel" class="reader-overlay" @click="store.closePanel()"></div>
      </Transition>
      <Transition name="slide-left">
        <div
          v-if="store.activePanel"
          class="reader-drawer"
          :class="{
            'with-custom-background': hasReaderBackground,
            'drawer-translucent': hasTranslucentPanel,
            'drawer-wide': store.activePanel === 'settings',
          }"
          :style="{ background: chromeTheme.popup, color: chromeTheme.fontColor, colorScheme: readerColorScheme }"
        >
          <ReaderCatalog
            v-if="store.activePanel === 'catalog' || store.activePanel === 'bookmark'"
            :initial-tab="store.activePanel === 'bookmark' ? 'bookmarks' : 'chapters'"
            :mini="appStore.miniMode"
            @jump-chapter="jumpFromCatalog"
          />
          <ReadSettings
            v-else-if="store.activePanel === 'settings'"
            @open-click-area="openClickAreaSettings"
          />
          <ReaderBookshelf v-else-if="store.activePanel === 'bookshelf'" />
          <ReaderSource v-else-if="store.activePanel === 'source'" />
          <ReplaceRuleManager v-else-if="store.activePanel === 'rule'" />
          <CacheManager v-else-if="store.activePanel === 'cache'" />
        </div>
      </Transition>
    </Teleport>

    <!--
      阅读页控件统一用 ReaderMobileControls(点击正文呼出上/下栏 + 左右悬浮钮),
      宽屏与迷你模式共用同一套交互与外观。
      历史: 宽屏曾走"鼠标移到左右边缘滑出竖栏"的独立组件, 已随本次统一删除
      (见 backups/2026-10-05-review-fixes/)。
    -->
    <ReaderMobileControls
      :show="showControls || !!store.activePanel"
      :mini="appStore.miniMode"
      :has-background="hasReaderBackground"
      :can-add-to-shelf="canAddToShelf"
      :adding-to-shelf="addingToShelf"
      :back-label="backLabel"
      @goBack="exitReader"
      @addToShelf="addCurrentBookToShelf"
      @scrollTop="scrollToTop"
      @scrollBottom="scrollToBottom"
      @prev="prevChapter"
      @next="nextChapter"
      @bookmark="toggleBookmark"
      @search="openSearch"
      @info="openInfo"
      @tts="handleTTS"
      @progress="openCachePanel"
      @seekChapter="jumpFromCatalog"
    />

    <Transition name="auto-reading-status">
      <div
        v-if="store.isAutoScrolling"
        class="auto-reading-status"
        :class="{ 'controls-open': showControls || !!store.activePanel }"
        role="status"
        aria-live="polite"
        :style="{
          '--auto-status-bg': chromeTheme.popup,
          '--auto-status-color': chromeTheme.fontColor,
        }"
        @click.stop
      >
        <span class="auto-reading-indicator" aria-hidden="true"></span>
        <span class="auto-reading-mode">{{ autoReadingModeLabel }}</span>
        <button type="button" title="停止自动翻页" aria-label="停止自动翻页" @click="stopAutoReadingFromStatus">
          <span aria-hidden="true"></span>
        </button>
      </div>
    </Transition>

    <ReaderTtsPanel
      :show="showTTSPanel"
      :state="ttsPanelDisplayState"
      :mini="appStore.miniMode"
      :theme="chromeTheme"
      :chapter-title="store.currentChapter?.title"
      :provider="store.speechConfig.provider"
      :provider-label="store.speechProviderLabel"
      :is-speaking="store.isSpeaking"
      :is-loading="store.isSpeechLoading"
      :is-paused="store.isPaused"
      :progress="store.speechProgress"
      :voices="store.voiceList"
      :voice-name="store.speechConfig.voiceName"
      :rate="store.speechConfig.speechRate"
      :pitch="store.speechConfig.speechPitch"
      :supports-pitch="store.speechConfig.provider === 'system'"
      :openai-model="store.speechConfig.openaiModel"
      :openai-voice="store.speechConfig.openaiVoice"
      :stop-after-minutes="store.speechConfig.stopAfterMinutes"
      :timer-text="speechTimerText"
      @close="closeTTSPanel"
      @prev="speechPrev"
      @toggle-play="toggleSpeechFromPanel"
      @stop="handleStopTTS"
      @next="speechNext"
      @voice-change="changeVoice"
      @openai-voice-change="changeOpenAIVoice"
      @rate-change="adjustSpeechRate"
      @pitch-change="adjustSpeechPitch"
      @timer-change="setSpeechTimer"
      @update:state="setTtsPanelState"
    />

    <!-- Main Content Area -->
    <div
      class="reader-scroll-container"
      :class="{
        'horizontal-page-mode': isHorizontalPageMode,
        'tts-panel-open': ttsPanelOpen,
      }"
      :style="{
        '--tts-panel-inset': `${ttsPanelInset}px`,
        '--reader-line-inset': `${readerLineInset}px`,
      }"
      ref="scrollContainerRef"
      @scroll="handleScroll"
      @load.capture="handleReaderImageLoad"
      @mousedown="handleManualReadingInput"
      @mousedown.capture="handleMouseDownSelection"
      @mousemove="handleMouseMoveSelection"
      @mouseup="handleMouseUpSelection"
      @wheel="handleManualReadingInput"
      @touchstart="handleTouchStart"
      @touchmove="handleTouchMove"
      @touchend="handleTouchEnd"
      @click="handleGlobalClick"
    >
      <div v-if="showChapterLoading" class="content-loading">
        <div class="loading-spinner"></div>
      </div>

      <!-- 打开书失败：不能只留一个转圈。目录抓取失败(书源地址不匹配、tocUrl 为空、
           站点超时)在旧实现里会永久停在加载态，用户只能反复换源摸索。 -->
      <div v-else-if="store.bookLoadError" class="book-load-error">
        <p class="book-load-error-title">加载失败</p>
        <p class="book-load-error-message">{{ store.bookLoadError }}</p>
        <div class="book-load-error-actions">
          <button type="button" class="book-load-error-btn primary" @click="retryOpenBook">重试</button>
          <!-- 换源面板靠 IPC 流探测可用书源, Web 端没有对应能力(见 ReaderSource) -->
          <button
            v-if="!appStore.isWebMode"
            type="button"
            class="book-load-error-btn"
            @click="openSourcePanelFromError"
          >换源</button>
          <button type="button" class="book-load-error-btn" @click="exitReader">{{ backActionText }}</button>
        </div>
      </div>

      <div v-else-if="offlineBannerText" class="offline-banner">
        {{ offlineBannerText }}
      </div>

      <article
        v-if="!showChapterLoading && !store.bookLoadError && !isContinuousMode"
        class="chapter-content"
        :class="{ 'horizontal-page-article': isHorizontalPageMode }"
        :style="{
          maxWidth: isHorizontalPageMode ? 'none' : (config.pageWidth + 'px'),
          fontFamily: currentFontFamily,
          fontSize: config.fontSize + 'px',
          fontWeight: config.fontWeight,
          lineHeight: config.lineHeight,
          '--reader-page-width': config.pageWidth + 'px',
          '--reader-side-padding': '24px',
          '--reader-page-vertical-padding': config.pageVerticalPadding + 'px',
          '--reader-page-step': horizontalPageStepStyle,
          '--reader-text-width': horizontalTextWidth + 'px',
        }"
      >
        <!-- 章节加载阶段：段评解析可能耗时数秒。做成浮层，三种阅读模式都能看到。 -->
        <div v-if="isHorizontalPageMode" class="horizontal-page-layout">
          <section class="horizontal-content-page">
            <div
              ref="chapterTextRef"
              class="horizontal-pages"
              :class="{
                'page-selection-unlocked': mouseSelectionUnlocked,
                'page-turn-in-progress': horizontalPageTurnInProgress,
                'page-selection-hidden': !mouseSelectionUnlocked,
              }"
            >
              <section
                v-for="(page, idx) in horizontalPages"
                :key="`h-page-${idx}`"
                class="horizontal-page"
                :style="{
                  transform: horizontalPageTransform(idx),
                  transitionDuration: horizontalPageTransitionDuration,
                  willChange: horizontalPageWillChange(idx),
                  userSelect: 'text',
                  WebkitUserSelect: 'text',
                }"
              >
                <div
                  class="chapter-text horizontal-page-content"
                  :style="{
                    '--p-spacing': config.paragraphSpacing + 'em',
                    '--reader-line-height': config.lineHeight.toString(),
                  }"
                  v-html="page"
                ></div>
              </section>
            </div>
          </section>
        </div>

        <div v-else>
          <div class="chapter-title">{{ store.displayChapterTitle || '加载中...' }}</div>

          <!-- 脚本规则没跑成时正文会回落到「不含脚本」的版本，与脚本本来就没启用
               看起来完全一样。必须显式说明，否则用户只会以为规则没效果。 -->
          <div v-if="store.replaceRulesDegraded" class="replace-rule-degraded">
            本章有 {{ store.failedScriptRuleCount }} 条净化脚本未能执行，正文按未执行脚本处理。
            <button type="button" class="replace-rule-degraded-link" @click="store.openPanel('rule')">
              查看规则
            </button>
          </div>

          <div
            ref="chapterTextRef"
            class="chapter-text"
            :style="{
              '--p-spacing': config.paragraphSpacing + 'em',
              '--reader-line-height': config.lineHeight.toString(),
            }"
            v-html="formattedContent"
          ></div>

          <div class="chapter-footer">
            <button class="next-btn" :disabled="!store.hasNext" @click="nextChapter">
              {{ store.hasNext ? '下一章' : '没有更多了' }}
            </button>
          </div>
        </div>
      </article>

      <div
        v-if="!showChapterLoading && !store.bookLoadError && isContinuousMode"
        class="continuous-reading"
        :style="{
          maxWidth: config.pageWidth + 'px',
          fontFamily: currentFontFamily,
          fontSize: config.fontSize + 'px',
          fontWeight: config.fontWeight,
          lineHeight: config.lineHeight,
        }"
      >
        <div v-if="continuousLoadingPrev" class="continuous-loading-inline">正在加载上一章...</div>

        <section
          v-for="chapter in continuousChapters"
          :key="chapter.index"
          class="chapter-content continuous-chapter"
          :class="{ 'continuous-volume': chapter.isVolume }"
          :data-chapter-index="chapter.index"
        >
          <!-- 卷标题章：章名照常渲染（与普通章节一致），但**不画正文区** ——
               卷章正文天然为空，留一个空块只会多出一段诡异的空白，让人以为
               这一章没加载出来。间隔由 `.continuous-volume` 拉大，作为分卷分隔。 -->
          <div class="chapter-title">{{ store.displayTitleOf(chapter) }}</div>

          <div
            v-if="!chapter.isVolume || chapter.isStructuralVolume === false"
            class="chapter-text"
            data-role="continuous"
            :data-chapter-index="chapter.index"
            :style="{
              '--p-spacing': config.paragraphSpacing + 'em',
              '--reader-line-height': config.lineHeight.toString(),
            }"
            v-html="chapter.html"
          ></div>
        </section>

        <div v-if="continuousLoadingNext" class="continuous-loading-inline">正在加载下一章...</div>
      </div>
    </div>



    <ReaderSearchPanel
      :show="showSearch"
      :theme="chromeTheme"
      :query="searchQuery"
      :results="searchResults"
      :active-index="searchIndex"
      :count="searchCount"
      :status="bookSearchStatus"
      @close="closeSearch"
      @search="runSearch"
      @next="nextSearchResult"
      @prev="prevSearchResult"
      @update:query="searchQuery = $event"
      @jump="jumpToSearchResult"
    />

    <Transition name="fade">
      <div
        v-if="selectionMenu.visible"
        class="selection-menu"
        :class="{ 'with-custom-background': hasReaderBackground }"
        @click.stop
        :style="{
          top: selectionMenu.top + 'px',
          left: selectionMenu.left + 'px',
          background: chromeTheme.popup,
          color: chromeTheme.fontColor,
        }"
      >
        <div class="selection-menu-text">{{ selectionMenu.text }}</div>
        <div class="selection-menu-actions">
          <button @click="() => addSelectionBookmark()">加入书签</button>
          <button @click="addSelectionReplaceRule('book')">按本书替换</button>
          <button @click="addSelectionReplaceRule('source')">按书源替换</button>
        </div>
      </div>
    </Transition>

    <Transition name="fade">
      <div
        v-if="readerContextMenu.visible"
        class="reader-context-menu"
        :style="{ top: `${readerContextMenu.top}px`, left: `${readerContextMenu.left}px`, background: chromeTheme.popup, color: chromeTheme.fontColor }"
        @click.stop
      >
        <button v-if="readerContextMenu.text" @click="searchContextSelection">搜索选中内容</button>
        <button v-if="readerContextMenu.text" @click="replaceContextSelection">替换</button>
        <button @click="bookmarkContextSelection">加入书签</button>
        <!-- 未加入书架时才出现（issue #28 第 1 点）。已上架时按需求直接隐藏，
             不在菜单里留一条永远禁用的灰项。 -->
        <button v-if="canAddToShelf" @click="addCurrentBookToShelf">
          {{ addingToShelf ? '正在加入…' : '加入书架' }}
        </button>
        <button :disabled="store.currentIndex <= 0 || store.loading" @click="prevChapterFromContextMenu">上一章</button>
        <button :disabled="!store.hasNext || store.loading" @click="nextChapterFromContextMenu">下一章</button>
        <button @click="openCatalogFromContextMenu">目录</button>
        <button
          v-if="!isLocalBook(store.book) && !appStore.isWebMode"
          @click="openSourceFromContextMenu"
        >换源</button>
        <button @click="toggleAutoReadingFromContextMenu">{{ store.isAutoScrolling ? '停止自动翻页' : '开始自动翻页' }}</button>
        <button @click="refreshFromContextMenu">刷新</button>
      </div>
    </Transition>

    <Teleport to="body">
      <Transition name="fade">
        <div
          v-if="replaceDialog.visible"
          class="reader-replace-overlay"
          @click.self="closeReplaceDialog"
        >
          <div
            class="reader-replace-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="reader-replace-title"
            :style="{ background: chromeTheme.popup, color: chromeTheme.fontColor }"
          >
            <h3 id="reader-replace-title">替换选中内容</h3>
            <label class="reader-replace-field">
              <span>匹配内容</span>
              <textarea v-model="replaceDialog.pattern" rows="3"></textarea>
            </label>
            <label class="reader-replace-field">
              <span>替换为</span>
              <textarea v-model="replaceDialog.replacement" rows="3" placeholder="留空则删除"></textarea>
            </label>
            <label class="reader-replace-check">
              <input v-model="replaceDialog.isRegex" type="checkbox">
              <span>使用正则表达式</span>
            </label>
            <div class="reader-replace-field">
              <span>生效范围</span>
              <div class="reader-replace-scopes">
                <button type="button" :class="{ active: replaceDialog.scope === 'book' }" @click="replaceDialog.scope = 'book'">本书</button>
                <button type="button" :class="{ active: replaceDialog.scope === 'source' }" @click="replaceDialog.scope = 'source'">当前书源</button>
                <button type="button" :class="{ active: replaceDialog.scope === 'global' }" @click="replaceDialog.scope = 'global'">全部书籍</button>
              </div>
            </div>
            <div class="reader-replace-actions">
              <button type="button" @click="closeReplaceDialog">取消</button>
              <button type="button" class="primary" :disabled="replaceDialog.saving || !replaceDialog.pattern.trim()" @click="saveReplaceDialog">
                {{ replaceDialog.saving ? '保存中...' : '保存' }}
              </button>
            </div>
          </div>
        </div>
      </Transition>
    </Teleport>

    <BookDetailModal
      v-model="showBookInfo"
      :book="bookInfoBook"
    />

    <!-- 点击区域设置：全屏九宫格直接铺在正文上（对齐手机端 MATCH_PARENT 对话框）。 -->
    <ClickAreaSettings
      v-if="showClickAreaSettings"
      @close="showClickAreaSettings = false"
    />

    <SourceBrowserPanel :request="sourceBrowser" :background="chromeTheme.popup" :color="chromeTheme.fontColor" @close="sourceBrowser = null" @toast="(message: string) => appStore.showToast(message)" @import-link="importFromLink" />
  </div>
</template>

<script setup lang="ts">
import { ref, computed, watch, onMounted, onUnmounted, nextTick, defineAsyncComponent } from 'vue'
import { onBeforeRouteLeave, useRouter } from 'vue-router'
import { useReaderStore, fontPresets, TOC_END_CHECK_INTERVAL_MS } from '../stores/reader'
import { useAppStore } from '../stores/app'
import { useBookshelfStore } from '../stores/bookshelf'
import { getBookInfo, getBookshelfWithCacheInfo } from '../api/bookshelf'
import { evalSourceClick, openExternalWindow, type ShowBrowserRequest } from '../api/sourceClick'
import { applySystemTheme } from '../utils/systemUi'
import { APP_VIEWPORT_CHANGE_EVENT, syncViewportSize } from '../utils/viewport'
import { isReaderInteractiveClickTarget } from '../utils/readerClick'
import {
  clickAreaZoneAt,
  type ClickAreaAction,
  type ClickAreaProfile,
} from '../utils/readerClickAreas'
import {
  READER_HOVER_HIDE_DELAY_MS,
  isReaderHoverPointInZone,
  shouldRevealReaderControls,
} from '../utils/readerHoverControls'
import { resolveReaderBackTarget } from '../utils/readerBack'
import { resolveReaderReturnLabel, resolveReaderReturnPath } from '../utils/readerReturn'
import {
  LOCAL_CHAPTER_LOADING_DELAY_MS,
  isChapterLoadingActive,
  shouldDeferChapterLoading,
  shouldShowChapterLoading,
} from '../utils/readerChapterLoading'
import { shouldPreferServerReadingPosition, toMillis, type ReadingPositionSnapshot } from '../utils/readingPosition'
import { isLocalBook, isLocalEpubBook, isLocalTxtBook } from '../utils/localBook'
import { PDF_PAGE_ATTR, isPdfBook, releasePdfBook, renderPdfChapterPages } from '../utils/pdfPages'
import { rewriteCssAssetUrls, toReaderAssetUrl } from '../utils/localEpubAsset'
import {
  processSourceImageOptions,
  reserveImageSpace,
  settleReaderImageLayout,
  rewriteSourceImageUrls,
} from '../utils/sourceImageOptions'
import { repairSourceImageHtml } from '../utils/sourceImageHtml'
import { sanitizeEpubChapterHtml, sanitizeSourceChapterHtml } from '../utils/readerHtmlSanitize'
import { anchorStartsReaderContent } from '../utils/readerAnchors'
import { handleReaderFontSizeWheel } from '../utils/readerFontSize'
import { createReaderProgressAutoSaveScheduler, createReaderProgressExitSaver } from '../utils/readerProgressAutoSave'
import {
  animatePageScrollTo,
  cancelPageScrollAnimation,
  clearContinuousPageHistory,
  getReaderPageBottomClip,
  getReaderPageBottomClipAt,
  findContinuousPageTarget,
  findReaderPageTargetFrom,
  getPageScrollAnimationTarget,
  invalidateReaderPageLayoutCache,
  isPageScrollAnimating,
} from '../utils/readerPaging'
import {
  clampReaderPageIndex,
  readerLandingPageIndexAfterPrevChapter,
  readerPageIndexFromProgress,
} from '../utils/readerPageIndex'
import { splitParagraphsAroundExisting, splitExistingParagraphsAtBreaks } from '../utils/readerParagraph'
import { normalizeSourceParagraphBlocks } from '../utils/sourceParagraphBlocks'
import { resolveReaderBackground } from '../utils/readerColor'
import { canAddCurrentBookToShelf, resolveShelfMembership } from '../utils/readerShelf'
import { resetFullscreenIntent, toggleAppFullscreen } from '../composables/useAppFullscreen'
import {
  hotkeyIdFromEvent,
  hotkeyIdFromMouseEvent,
  hotkeyIdFromWheelEvent,
  isActionAllowedWhilePanelOpen,
  isHotkeyCaptureActive,
  isMouseButtonHotkeyBlocked,
  isPointerHotkeyBlocked,
  mouseButtonHotkeyAction as resolveMouseButtonHotkeyAction,
  resolveHotkeyAction,
  shouldPreventSystemMenuKey,
  type HotkeyActionId,
} from '../utils/readerHotkeys'
import type { Book } from '../types'

import ReaderMobileControls from '../components/reader/ReaderMobileControls.vue'
import SourceBrowserPanel from '../components/SourceBrowserPanel.vue'
import { useReaderSearch, type SearchLocateOptions } from '../composables/useReaderSearch'
import { useReaderSelection } from '../composables/useReaderSelection'
import { useHorizontalPaging, rememberDecodedImageSize } from '../composables/useHorizontalPaging'
import { useContinuousReading } from '../composables/useContinuousReading'
import { useReaderAutoPlayback } from '../composables/useReaderAutoPlayback'
import { useSourceImport } from '../composables/useSourceImport'

const ReaderCatalog = defineAsyncComponent(() => import('../components/reader/ReaderCatalog.vue'))
const ReadSettings = defineAsyncComponent(() => import('../components/reader/ReadSettings.vue'))
const ReaderBookshelf = defineAsyncComponent(() => import('../components/reader/ReaderBookshelf.vue'))
const ReaderSource = defineAsyncComponent(() => import('../components/reader/ReaderSource.vue'))
const ReplaceRuleManager = defineAsyncComponent(() => import('../components/reader/ReplaceRuleManager.vue'))
const CacheManager = defineAsyncComponent(() => import('../components/reader/CacheManager.vue'))
const BookDetailModal = defineAsyncComponent(() => import('../components/BookDetailModal.vue'))
// 点击区域是全屏铺在正文上的面板，一进阅读页就要能秒开（从设置抽屉里点出来时
// 抽屉会先收起，异步 chunk 还在路上会闪一下空屏），所以同步引入。
import ClickAreaSettings from '../components/reader/ClickAreaSettings.vue'
const ReaderTtsPanel = defineAsyncComponent(() => import('../components/reader/ReaderTtsPanel.vue'))
/** 面板三态的运行时类型只用于本地状态标注, 与组件里的定义保持字面量一致即可。 */
type TtsPanelState = 'expanded' | 'bar' | 'bubble'
const ReaderSearchPanel = defineAsyncComponent(() => import('../components/reader/ReaderSearchPanel.vue'))

const router = useRouter()
const store = useReaderStore()
const appStore = useAppStore()
const shelfStore = useBookshelfStore()
// 书源面板里点「一键导入」(yuedu:// / legado://) 时由这里完成入库。
const { importFromLink } = useSourceImport()
const READER_POSITION_PREFIX = 'reader-position:'
const SERVER_PROGRESS_AUTOSAVE_MS = 10000

type SavedReadingPosition = ReadingPositionSnapshot

const CONTINUOUS_POSITION_ANCHOR_RATIO = 0.12

function debugPositionLog(message: string, payload?: unknown) {
  console.log('[pos]', message, payload ?? '')
}

/** 书源脚本(java.log / java.toast)日志转发开关：排查书源面板时置 true。 */
const SOURCE_CLICK_LOG_ENABLED = false
function sourceClickLog(message: string, payload?: unknown) {
  if (!SOURCE_CLICK_LOG_ENABLED) return
  console.log('[source-click]', message, payload ?? '')
}

const config = computed(() => store.config)
/**
 * 章节加载阶段文案。
 *
 * 后端只在**真正发起网络请求**时才推阶段，缓存命中不会有任何阶段，
 * 所以这里为空即表示「没在加载」，不需要额外判断 `store.loading`。
 * 「解析」一步通常最慢（书源脚本 + 段评请求）。
 *
 * 换源（`switchingSource`）单列一条：它先要抓新源的详情页，那一步在
 * `loadStage` 里没有对应的阶段。面板开着时由面板自己显示「正在切换…」，
 * 只有用户把面板关掉（换源仍在跑）才由这条浮条接管提示。
 */
const loadStageText = computed(() => {
  switch (store.loadStage) {
    case 'fetching':
      return '正在获取章节…'
    case 'parsing':
      return '正在解析正文与段评…'
    case 'caching':
      return '正在保存到本地…'
    default:
      return store.switchingSource && !store.activePanel ? '正在切换书源…' : ''
  }
})
const theme = computed(() => store.readerTheme)
const effectiveFontColor = computed(() => theme.value.fontColor)
const effectiveTextOpacity = computed(() => config.value.readerTextOpacity)
/** 选区背景固定为正文色，文字按背景亮度取黑/白，避免浅色主题下文字发灰看不清。 */
const selectionTextColor = computed(() => {
  const hex = theme.value.fontColor.replace('#', '')
  if (hex.length !== 3 && hex.length !== 6) return '#fff'
  const value = hex.length === 3
    ? hex.split('').map(ch => parseInt(ch + ch, 16)).join('')
    : hex
  const r = Number.parseInt(value.slice(0, 2), 16)
  const g = Number.parseInt(value.slice(2, 4), 16)
  const b = Number.parseInt(value.slice(4, 6), 16)
  const luminance = (r * 299 + g * 587 + b * 114) / 1000
  return luminance > 150 ? '#1f1f1f' : '#fff'
})
const chromeTheme = computed(() => store.chromeTheme)
/** 阅读页背景来源: 专属图 > 自定义色 > 桌面图 > 主题。 */
const readerBackgroundSource = computed(() => resolveReaderBackground({
  customBackgroundColor: store.readerBackgroundColor,
  readerBackgroundImage: config.value.readerBackgroundImage,
  backgroundImage: config.value.backgroundImage,
  applyBackgroundToReader: config.value.applyBackgroundToReader,
}))
/** 背景图由 App 外壳在最底层统一铺(标题栏也在其内), 这里只要让开位置。
 *  阅读页自己再铺一层会导致同一张图叠两次、透明度相乘。 */
const shellPaintsBackground = computed(() => (
  readerBackgroundSource.value === 'readerImage' || readerBackgroundSource.value === 'desktopImage'
))
/** 工具栏等界面元素的「有背景图」判断, 供毛玻璃样式使用。 */
const hasReaderBackground = computed(() => shellPaintsBackground.value)
/** 浮层底板是否半透明(用户调低了「面板不透明度」)。半透明时才上毛玻璃:
 *  实色底板再叠 blur 只是白耗 GPU, 而模糊层在实色下也完全看不出来。 */
const hasTranslucentPanel = computed(() => store.config.panelOpacity < 1)
const readerColorScheme = computed(() => store.isNight || theme.value.name === '暗灰' ? 'dark' : 'light')

const scrollContainerRef = ref<HTMLElement>()
const chapterTextRef = ref<HTMLElement>()
let readerPageClipToken = 0
/** 上一次连续阅读翻页命令的最终目标；用来区分「补间自己滚到位」和用户手动滚动。 */
let lastContinuousPageTarget: number | null = null
/** 正文区上下留白（px）。让可视正文高度恰好是行高的整数倍，页顶页底才能同时对齐整行。 */
const readerLineInset = ref(0)
/** 上/下工具栏是否呼出。代理到 store, 让标题栏(在 App 顶层渲染)也能读到：
 *  无背景图时标题栏保持透明，有背景图时切成与工具栏同层的玻璃。 */
const showControls = computed({
  get: () => store.readerControlsVisible,
  set: (value: boolean) => { store.readerControlsVisible = value },
})
const isMobile = ref(false)

/* ─── 鼠标靠近边缘自动展开菜单栏 ───
 *  桌面环境(有真实指针、支持悬停)下, 指针进入阅读区 上/下/左/右 边缘的热区就展开
 *  上/下菜单栏与两侧悬浮钮, 离开热区即收回(READER_HOVER_HIDE_DELAY_MS)。
 *  触摸设备不启用(触摸没有「悬停」这一状态); 迷你窗口也不启用 —— 小窗只有
 *  240px 高, 上下各 60px 的热区会占掉一半高度, 鼠标随便一停就把菜单栏顶出来。
 *  热区边界与展开规则见 utils/readerHoverControls(已单测覆盖)。 */
const supportsHoverPointer = ref(false)
/** 指针是否停在边缘热区内(含热区里的正文)。 */
let hoverPointerInZone = false
/** 指针是否停在菜单栏自身上。菜单栏比热区高(底栏两行), 指针停在其上视为"没走开"。 */
let hoverPointerOnControls = false
/** 点击收起后, 直到指针离开热区前都不再自动展开 —— 否则贴着边缘点正文会立刻弹回。 */
let hoverRevealSuppressed = false
let hoverHideTimer: number | null = null
let hoverMediaQuery: MediaQueryList | null = null
let hoverSupportStop: (() => void) | null = null

/** 热区以**阅读区**为基准, 而不是整个窗口: 阅读区顶边在标题栏之下,
 *  若按 window 从顶边算, 顶部 60px 热区会被标题栏吃掉大半。
 *  坐标一并换算成相对阅读区的, 与 rect 尺寸配成一对。 */
function readerHoverFrame(element: EventTarget | null) {
  const rect = (element as HTMLElement | null)?.getBoundingClientRect?.()
  if (!rect || rect.width <= 0 || rect.height <= 0) return null
  return {
    rect,
    viewport: { width: rect.width, height: rect.height },
  }
}

function cancelHoverHide() {
  if (hoverHideTimer !== null) {
    clearTimeout(hoverHideTimer)
    hoverHideTimer = null
  }
}

/** 收起菜单栏。延迟为 0 时直接收, 不留异步尾巴(与 readest 的 mouseleave 立即隐藏一致)。 */
function hideControlsNow() {
  // 面板占用界面期间不收起。光标若一动不动, 面板关闭后单靠 pointermove 无法
  // 再纠正, 所以由下面 watch(store.activePanel) 补一次判定。
  if (store.activePanel) return
  showControls.value = false
}

/** 指针离开热区后收起: 延迟见 READER_HOVER_HIDE_DELAY_MS(当前为 0, 即立即收起)。 */
function scheduleHoverHide() {
  cancelHoverHide()
  if (READER_HOVER_HIDE_DELAY_MS <= 0) {
    hideControlsNow()
    return
  }
  hoverHideTimer = window.setTimeout(() => {
    hoverHideTimer = null
    hideControlsNow()
  }, READER_HOVER_HIDE_DELAY_MS)
}

/** 搜索/朗读/书详情/书源面板等浮层打开时不自动展开。 */
function readerOverlayOpen() {
  return showSearch.value
    || showTTSPanel.value
    || showBookInfo.value
    || !!sourceBrowser.value
    || showClickAreaSettings.value
}

function handleReaderPointerMove(event: PointerEvent) {
  // 触摸不产生「悬停」语义, 仍走点击呼出。这里要先把指针状态清掉: 触摸屏笔记本上
  // 鼠标可能刚把状态留成"停在热区里", 不清就会与点击后的静默叠加成死角。
  if (!supportsHoverPointer.value || event.pointerType === 'touch') {
    hoverPointerInZone = false
    hoverPointerOnControls = false
    hoverRevealSuppressed = false
    return
  }
  const target = event.target as Element | null
  hoverPointerOnControls = !!target?.closest?.('.mobile-controls')
  const frame = readerHoverFrame(event.currentTarget)
  const inZone = !!frame && isReaderHoverPointInZone(
    { x: event.clientX - frame.rect.left, y: event.clientY - frame.rect.top },
    frame.viewport,
  )
  hoverPointerInZone = inZone

  if (!inZone && !hoverPointerOnControls) {
    // 指针走开即解除点击后的静默。
    hoverRevealSuppressed = false
    // 只按"指针停在菜单栏上"豁免收起: 热区里还有正文, 停在那儿滚动不该让菜单栏常驻。
    if (showControls.value) scheduleHoverHide()
    return
  }

  cancelHoverHide()
  if (hoverRevealSuppressed) return
  if (!frame) return
  if (shouldRevealReaderControls(
    { x: event.clientX - frame.rect.left, y: event.clientY - frame.rect.top },
    frame.viewport,
    { panelOpen: !!store.activePanel, overlayOpen: readerOverlayOpen() },
  )) {
    showControls.value = true
  }
}

/** 指针离开整个阅读区(移出窗口/移到标题栏等外层区域)时按"离开热区"处理。 */
function handleReaderPointerLeave(event: PointerEvent) {
  if (!supportsHoverPointer.value || event.pointerType === 'touch') {
    hoverPointerInZone = false
    hoverPointerOnControls = false
    hoverRevealSuppressed = false
    return
  }
  hoverPointerInZone = false
  hoverPointerOnControls = false
  hoverRevealSuppressed = false
  if (showControls.value) scheduleHoverHide()
}

/** 点击收起菜单栏(正文中部、正文空白处共用)。 */
function collapseControlsByClick() {
  cancelHoverHide()
  showControls.value = false
  // 悬停模式下指针多半还贴着边缘, 静默到它离开热区为止。
  if (supportsHoverPointer.value && (hoverPointerInZone || hoverPointerOnControls)) {
    hoverRevealSuppressed = true
  }
}

/** 是否支持悬停展开: 桌面指针 + 非迷你窗口 + 用户没有关掉这个功能。 */
function syncHoverPointerSupport() {
  supportsHoverPointer.value = !!hoverMediaQuery?.matches
    && !appStore.miniMode
    && config.value.hoverRevealControls
  if (!supportsHoverPointer.value) {
    hoverPointerInZone = false
    hoverPointerOnControls = false
    hoverRevealSuppressed = false
    cancelHoverHide()
  }
}

/** 面板打开时不自动展开(面板已占满视线), 关闭后补一次收起判定。 */
watch(() => store.activePanel, (open) => {
  if (open) {
    cancelHoverHide()
    return
  }
  if (showControls.value && !hoverPointerInZone && !hoverPointerOnControls) scheduleHoverHide()
})

let speechTimerTicker: number | null = null
let readerViewUnmounted = false
/** 挂载流程是否已跑完。resize 的重新分页要等它结束: 挂载自己会重建一次分页,
 *  提前触发会和它撞在一起(见 checkMedia 的注释)。 */
let mounted = false
let suppressNextTapUntil = 0
const readerContextMenu = ref({ visible: false, top: 0, left: 0, text: '' })
const replaceDialog = ref({
  visible: false,
  pattern: '',
  replacement: '',
  scope: 'book' as 'book' | 'source' | 'global',
  isRegex: false,
  saving: false,
})
const sourceBrowser = ref<ShowBrowserRequest | null>(null)

function openSourceBrowserPanel(request: ShowBrowserRequest) {
  // 独立窗口：段评 / 本章说这类页面是 SPA，靠在真实域名下运行才正常
  // （localStorage、Cookie、XHR 都是同源）。放在 iframe 面板里得一层层桥接，
  // 漏一处就是白屏，因此这类请求直接开窗口。
  if (request.externalWindow) {
    // 带上书源地址：独立窗口据此套用书源 UA、按移动/桌面选尺寸、注入 Cookie。
    // 缺了它，移动端 H5 页面会按桌面宽度渲染，显示不全且滑不动。
    // `awaitPanelId` 非空时表示脚本正在等这个窗口关闭，关窗要唤醒它。
    void openExternalWindow(
      request.url,
      request.title || undefined,
      request.bookSourceUrl || undefined,
      request.awaitPanelId || undefined,
    )
    return
  }
  if (!request.panelId) {
    console.warn('[source-click] showBrowser 缺少 panelId')
    return
  }
  sourceBrowser.value = request
}
let restorePositionTimer: number | null = null
let persistPositionTimer: number | null = null
let legadoPositionRestoreTimer: number | null = null
let legadoPositionRestoreAttempts = 0
let legadoPositionRestoreSettling = false
let legadoPositionRestoreTargetTop = 0
let legadoPositionRestoreTargetMaxScroll = 0
const pendingRestorePosition = ref<SavedReadingPosition | null>(null)
const pendingLegadoPageRestore = ref<{
  index: number
  position: number
  progress: number
  token: number
} | null>(null)
let pendingRestoreAttempts = 0
let skipPositionRestoreIndex: number | null = null

/** 「往前翻跨章」的落位意图: 目标章(上一章)的索引, 期望落在它的**末页**。
 *  分页重建完成后由 applyPendingPrevChapterLanding 消费(见那边的说明)。 */
let pendingPrevChapterLandingIndex: number | null = null

/** 标记某章节的进入来自滚动/主动跳转, 无需恢复上次阅读位置。
 *
 *  这里**不能**用"带过期的乐观标记"来实现: 跨章翻页要等书源正文返回才真正切
 *  过去, 网络慢或未命中缓存时可能远超 1 秒。旧实现的 1 秒过期会在这段时间里
 *  静默失效, 随后的位置恢复便读到该章历史位置并把页码拽走 —— 表现就是"从上一
 *  章末页翻进来, 却落在上次读到的第 3 页"(issue #14 第 9 条的变体)。
 *
 *  标记因此改为**计数消费**: 只在"下一次进入索引 index 的那一次"生效, 由
 *  consumeSkipPositionRestore 取走并立即作废, 与耗时无关。残留也不会误吞后续
 *  打开书籍的位置恢复 —— 换书时 bookUrl watcher 会清掉它。 */
function markSkipPositionRestore(index: number) {
  skipPositionRestoreIndex = index
}

/** 消费一次跳过标记: 命中才作废, 保证一次进入最多被豁免一次。 */
function shouldSkipPositionRestore(index: number) {
  if (skipPositionRestoreIndex == null) return false
  if (skipPositionRestoreIndex !== index) return false
  skipPositionRestoreIndex = null
  return true
}
let suppressPositionSaveUntil = 0
let suppressContinuousScrollSyncUntil = 0
let suppressContinuousAutoLoadUntil = 0
const restoreStabilizeTimers: number[] = []
const serverProgressAutoSaveScheduler = createReaderProgressAutoSaveScheduler({
  intervalMs: SERVER_PROGRESS_AUTOSAVE_MS,
  flush: () => store.flushProgressToServer(),
})
const readerProgressExitSaver = createReaderProgressExitSaver({
  disposeAutoSave: () => serverProgressAutoSaveScheduler.dispose(),
  savePosition: () => saveReadingPosition({ force: true }),
  flushToServerKeepalive: () => store.flushProgressToServerKeepalive(true),
  flushToLegado: async () => {
    await store.syncCurrentBookProgressFromLegadoOnExit()
  },
})
const isPdfBookMode = computed(() => isPdfBook(store.book))
// 分页和进度恢复完成前隐藏正文，避免先闪出第一页。
const initialLandingSettled = ref(isPdfBookMode.value)
function settleInitialLanding() {
  initialLandingSettled.value = true
}
/**
 * 本地 PDF 走「逐页 canvas」渲染, 既不参与按字号重排的左右翻页 (那会把一张
 * 整页图切成几块), 也不进连续阅读: 那里的正文分散在多章块里, 而页渲染与
 * 释放都是按单章做的 —— 一章一屏才能保证换章时把上一章的 canvas 全部回收。
 */
const isContinuousMode = computed(
  () =>
    !isPdfBookMode.value &&
    (config.value.readMethod === '上下滚动' || config.value.readMethod === '上下滚动2'),
)
const hideReadChaptersMode = computed(
  () => !isPdfBookMode.value && config.value.readMethod === '上下滚动2',
)
const isHorizontalPageMode = computed(
  () => config.value.readMethod === '左右翻页' && !isPdfBookMode.value,
)
/** 自动阅读状态条上的方式说明: 左右分页是逐页翻, 其余是连续滚动。 */
const autoReadingModeLabel = computed(() => (isHorizontalPageMode.value ? '翻页' : '平滑'))
const isIosWebkit = computed(() => {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : ''
  return /iPhone|iPad|iPod/i.test(ua) || (/Macintosh/i.test(ua) && typeof navigator !== 'undefined' && navigator.maxTouchPoints > 1)
})
const disableSystemCallout = computed(() => {
  return isIosWebkit.value && isMobile.value && config.value.selectAction === 'popup'
})
/** 连续阅读模式的「原地刷新」不显示全屏加载态: 章节列表必须留在 DOM 里。
 *  一旦卸载, `.content-loading` 的 height:100% 会让滚动容器内容塌缩、
 *  scrollTop 被夹到 0, 重新挂载后 handleScroll 会把第一项(上一章)判为当前章。 */
const rawChapterLoading = computed(() => isChapterLoadingActive({
  loading: store.loading,
  continuousMode: isContinuousMode.value,
  refreshing: store.refreshing,
}))

/**
 * 本地书的加载动画延迟显示(见 utils/readerChapterLoading 的说明)。
 *
 * 只影响可见动画, 不动 `store.loading`: 分页落位、进度保存都要拿它判断
 * "正文是否还在路上"。首次打开本地书时同样保持中性背景，不挂加载圈；只有正文
 * 已经展示过、后续换章可能真的等较久时，才在延迟窗口结束后显示动画。
 */
const hasRenderedChapter = computed(() => Boolean(store.content))
/**
 * 哪些书可以延迟加载动画: 本地 TXT/EPUB 的正文是磁盘上的 HTML/纯文本, 取回即可见。
 *
 * 本地 PDF 不算: 它的章节正文只是占位符, 真正的画面要 pdf.js 逐页画 canvas
 * (跳章还要先回收上一章的 canvas), 延迟隐掉加载圈只会让用户对着空白等更久。
 */
const deferChapterLoading = computed(() => (
  isLocalBook(store.book) && !isPdfBookMode.value
))
const localChapterLoadingVisible = ref(false)
let localChapterLoadingTimer: number | null = null
watch(
  [rawChapterLoading, deferChapterLoading, hasRenderedChapter],
  ([loadingNow, deferrable]) => {
    const defer = shouldDeferChapterLoading({
      loading: loadingNow,
      deferrable,
      localIndicatorVisible: localChapterLoadingVisible.value,
    })
    if (!defer) {
      if (localChapterLoadingTimer !== null) {
        clearTimeout(localChapterLoadingTimer)
        localChapterLoadingTimer = null
      }
      localChapterLoadingVisible.value = false
      return
    }
    if (!hasRenderedChapter.value) {
      if (localChapterLoadingTimer !== null) {
        clearTimeout(localChapterLoadingTimer)
        localChapterLoadingTimer = null
      }
      localChapterLoadingVisible.value = false
      return
    }
    if (localChapterLoadingTimer !== null) return
    localChapterLoadingTimer = window.setTimeout(() => {
      localChapterLoadingTimer = null
      localChapterLoadingVisible.value = true
    }, LOCAL_CHAPTER_LOADING_DELAY_MS)
  },
  { immediate: true },
)
/** 阅读页是否画全屏加载圈: 书源立即画, 本地书延迟画(毫秒级读完就完全不画)。 */
const showChapterLoading = computed(() => shouldShowChapterLoading({
  loading: store.loading,
  continuousMode: isContinuousMode.value,
  refreshing: store.refreshing,
  deferrable: deferChapterLoading.value,
  localIndicatorVisible: localChapterLoadingVisible.value,
}))
const touchState = ref({
  startX: 0,
  startY: 0,
  startAt: 0,
  moving: false,
  horizontalLocked: false,
})
const showBookInfo = ref(false)
const bookInfoBook = ref<Book | null>(null)
/** 全屏「点击区域设置」是否展开。 */
const showClickAreaSettings = ref(false)

/**
 * 当前生效的是哪一套九宫格。
 *
 * 与下面的三分区分支同一个判据：左右分页模式用 `paged`，其余（上下滑动/上下滚动/
 * 连续阅读）用 `scroll`。PDF 是单章模式、不走左右分页，因此固定归到 `scroll`。
 */
const activeClickAreaProfile = computed<ClickAreaProfile>((
  () => (isHorizontalPageMode.value ? 'paged' : 'scroll')
))

/**
 * 从设置抽屉里请求打开点击区域设置。
 *
 * 先把抽屉收起来再挂面板：面板是半透明黑遮罩铺满整屏，抽屉还开着的话右半边会
 * 露出设置页，看不到"点这里会命中哪一格"的真实布局（手机端这个对话框本来就是
 * 从「更多设置」点出来后整屏盖住正文的）。
 */
function openClickAreaSettings() {
  store.closePanel()
  showClickAreaSettings.value = true
}

/* ─── 「加入书架」（issue #28 第 1 点）───
 *  场景：从书源搜索/发现页直接点进来阅读，这本书并没有进书架。
 *  在此之前只能去书架页或详情弹窗里加，阅读页里没有任何入口。
 *
 *  判定放在 utils/readerShelf 里（有单测）：它在书架没加载完时返回 `unknown`
 *  而不是「未上架」—— 否则会把已在书架的书也显示成「加入书架」，点下去
 *  是覆盖写。 */
const addingToShelf = ref(false)

const shelfMembership = computed(() => resolveShelfMembership(store.book, {
  books: shelfStore.books,
  loaded: shelfStore.loaded,
  loading: shelfStore.loading,
}))

/** 是否该显示「加入书架」入口。已上架、状态未知、Web 端都不显示。 */
const canAddToShelf = computed(() => canAddCurrentBookToShelf(shelfMembership.value, {
  readonly: appStore.isWebMode || isLocalBook(store.book),
  adding: addingToShelf.value,
}))
const showTTSPanel = ref(false)
const ttsPanelDismissed = ref(false)
/**
 * 听书面板形态：展开设置 / 单行控制条 / 圆形气泡。
 *
 * 默认单行: 展开态含音色、语速、语调、定时停止等设置, 高度约为视口三分之一,
 * 而它是 fixed 浮层、不参与滚动, 听书时想看对应正文就会被它挡住。
 * 单行只占一条, 播放/切段这些高频操作仍然随手可用; 圆形气泡是给"只想听、不看屏"用的。
 */
const TTS_PANEL_STATE_KEY = 'reader-ttsPanelState'
const ttsPanelState = ref<TtsPanelState>(readTtsPanelState())

function readTtsPanelState(): TtsPanelState {
  try {
    const saved = localStorage.getItem(TTS_PANEL_STATE_KEY)
    // 缺省单行: 首次打开听书不该先挡掉正文。
    return saved === 'expanded' || saved === 'bubble' ? saved : 'bar'
  } catch {
    return 'bar'
  }
}

function setTtsPanelState(value: TtsPanelState) {
  ttsPanelState.value = value
  try {
    localStorage.setItem(TTS_PANEL_STATE_KEY, value)
  } catch { /* 存储不可用时仅本次生效 */ }
}

/**
 * 听书面板实际渲染的形态：迷你窗口里一律用圆形气泡（现有最小形态）。
 * 只是显示层覆盖，不动用户保存的偏好（ttsPanelState）—— 退出迷你模式后
 * 用户原来选的展开/单行会自动回来。
 */
const ttsPanelDisplayState = computed<TtsPanelState>(() =>
  appStore.miniMode ? 'bubble' : ttsPanelState.value,
)

/**
 * 听书面板浮层给正文让出的底部空间。
 *
 * 面板是 fixed 浮层、不参与滚动: 分页模式下页高恒等于容器高, 被它盖住的行永远
 * 翻不出来; 滚动模式下滚到底也仍有最后几行藏在它后面。两种模式统一按面板高度
 * 收缩容器。
 *
 * 高度取实测值而不是写死: 收起/展开态差着好几百像素, 写死会让收起态白白浪费
 * 一大片正文空间。
 */
const ttsPanelOpen = ref(false)
const ttsPanelInset = ref(0)
const TTS_PANEL_GAP = 12
/** 面板刚打开时可能还没渲染完: 用 rAF 重试, 但要设上限, 否则面板永久不出现时会空转。 */
let ttsPanelMeasureAttempts = 0

function measureTtsPanelInset() {
  // 圆形气泡几乎不挡正文, 让空间反而白亏一块; 只有条形/展开态才收缩。
  // 这里必须看实际渲染的形态: 迷你模式把面板压成了气泡, 若仍按用户偏好
  // (可能是 expanded) 判断, 正文会白白少一条。
  if (!showTTSPanel.value || ttsPanelDisplayState.value === 'bubble') {
    ttsPanelMeasureAttempts = 0
    ttsPanelOpen.value = false
    ttsPanelInset.value = 0
    return
  }
  const panel = document.querySelector('.tts-controls') as HTMLElement | null
  if (!panel) {
    // 还没渲染出来: 下一帧再量。这一帧先按"已打开"处理, 但不改高度,
    // 免得用 0 当高度放行一次、把底部内容露出去。
    ttsPanelOpen.value = true
    if (ttsPanelMeasureAttempts >= 8) return
    ttsPanelMeasureAttempts += 1
    requestAnimationFrame(measureTtsPanelInset)
    return
  }
  ttsPanelMeasureAttempts = 0
  // 距视口底部的距离 = 面板底部留白; 让出 面板高 + 该留白 + 一点间距。
  const panelRect = panel.getBoundingClientRect()
  const inset = Math.round(window.innerHeight - panelRect.top + TTS_PANEL_GAP)
  ttsPanelOpen.value = true
  ttsPanelInset.value = Math.max(0, inset)
}
const offlineCachedCount = ref(0)
const speechTimerNow = ref(Date.now())
const speechTimerText = computed(() => {
  if (!store.speechStopAt) return ''
  const remainMs = store.speechStopAt - speechTimerNow.value
  if (remainMs <= 0) return ''
  const totalMinutes = Math.ceil(remainMs / 60000)
  if (totalMinutes >= 60) {
    const hours = Math.floor(totalMinutes / 60)
    const minutes = totalMinutes % 60
    return minutes ? `${hours}小时${minutes}分钟后停止` : `${hours}小时后停止`
  }
  return `${totalMinutes}分钟后停止`
})
const {
  showSearch,
  searchQuery,
  searchResults,
  searchIndex,
  searchCount,
  bookSearchStatus,
  openSearch,
  closeSearch,
  runSearch,
  nextSearchResult,
  prevSearchResult,
  jumpToSearchResult,
  handleContentUpdated,
  handlePresentationUpdated,
} = useReaderSearch(store, locateSearchMatch)
const {
  selectionMenu,
  mouseSelectionUnlocked,
  suppressNextReaderClick,
  suppressSelectionCloseUntil,
  hideSelectionMenu,
  scheduleSelectionMenuUpdate,
  handleMouseDownSelection,
  handleMouseMoveSelection,
  handleMouseUpSelection,
  clearSelectionBeforePageTurn,
  clearSelectionAfterPageTurn,
  isDraggingSelection,
  handleTouchEndSelection,
  handleSelectionChange,
  addSelectionBookmark,
  addSelectionReplaceRule,
  clearSelectionState,
  disposeSelection,
} = useReaderSelection(
  store,
  appStore,
  computed(() => ({ selectAction: config.value.selectAction })),
  scrollContainerRef,
)

const offlineBannerText = computed(() => {
  if (appStore.isOnline) return ''
  if (offlineCachedCount.value > 0) {
    return `离线模式：当前书已缓存 ${offlineCachedCount.value} 章，可继续阅读已缓存章节`
  }
  return '离线模式：当前书没有本地缓存，未缓存章节将无法打开'
})

/**
 * 刷新「当前书已缓存多少章」。
 *
 * 只服务离线横幅 —— 在线时 `offlineBannerText` 恒为空串，这个数字根本不会被
 * 显示。而它背后是一次 `get_shelf_book_with_cache_info`：整本书架逐本 `read_dir`
 * + 对每本没有目录缓存的书**后台重新抓目录**（后端 prefetch 分支）。原先它挂在
 * `store.content` 的 watcher 上 —— 也就是**每翻一章**都跑一遍，一本 3000 章的书
 * 翻两章就要把整本书架扫两遍，还会顺手向十几个站点发起目录请求，正好和当前章
 * 的正文请求抢连接池。手机端也没有这个开销：缓存计数是本地 SQLite 的
 * `getChapterCount`，一次索引查询。
 *
 * 因此在线时直接跳过（数值保持 0，不影响任何可见 UI），只有真正离线才去查。
 */
async function refreshOfflineCacheState() {
  if (appStore.isOnline || !store.book) {
    offlineCachedCount.value = 0
    return
  }
  // prefetch: false —— 阅读页只要这个数字，不该为此让后端把整个书架里缺目录的书
  // 都抓一遍（那会和正在读的这章的正文请求抢连接池与书源限速额度）。
  const books = await getBookshelfWithCacheInfo({ prefetch: false }).catch(() => [])
  offlineCachedCount.value = books.find((book) => book.bookUrl === store.book?.bookUrl)?.cachedChapterCount || 0
}

let refreshOfflineCacheStateTimer: number | null = null

function scheduleRefreshOfflineCacheState() {
  if (refreshOfflineCacheStateTimer) clearTimeout(refreshOfflineCacheStateTimer)
  refreshOfflineCacheStateTimer = window.setTimeout(() => {
    void refreshOfflineCacheState()
  }, 120)
}

/** 断网后才需要这个数字：进入离线时补查一次，恢复在线时清空。 */
watch(() => appStore.isOnline, (online) => {
  if (!online) scheduleRefreshOfflineCacheState()
})

/** resize 后的重新分页要防抖: 拖拽窗口会连续触发 resize, 每次重建都是重量级
 *  (逐段二分测量)。不防抖会有多个重建并发, 先完成的那个可能读到后一次写入的
 *  pages, 却拿自己那份已过期的 progress 去映射索引, 结果是位置不准 + 抖动。 */
let horizontalRebuildTimer: number | null = null
const loadedReaderImageSizes = new Map<string, string>()

function checkMedia() {
  isMobile.value = window.innerWidth <= 768
  // 挂载流程自己会重建(见 onMounted 的 rebuildHorizontalPages), 这里若也排一次
  // 重建就会双重重建 —— 而且后一次的 progress 是拿前一次刚写好的索引算的, 等于
  // 白白多做一轮重量级测量, 还可能把位置恢复的结果覆盖掉。
  if (!mounted) return
  scheduleHorizontalRebuild()
}

function scheduleHorizontalRebuild() {
  if (horizontalRebuildTimer) clearTimeout(horizontalRebuildTimer)
  if (horizontalPageTurnTimer !== null) {
    clearTimeout(horizontalPageTurnTimer)
    horizontalPageTurnTimer = null
  }
  horizontalPageTurnInProgress.value = false
  horizontalRebuildTimer = window.setTimeout(() => {
    horizontalRebuildTimer = null
    if (!isHorizontalPageMode.value) return
    // 这里**不**提前调 updateHorizontalMetrics(): 它会立刻改写 --reader-page-step,
    // 而 horizontalPages 还是按旧尺寸分的页, 重建完成前的那一两帧会错位闪烁。
    // rebuildHorizontalPages 内部本来就会重算 metrics。
    //
    // 窗口尺寸变化会改变行宽与每页容量, 页边界必须重算 —— 沿用旧分页会出现半页
    // 错位。与排版参数变化一致: 按**阅读进度比例**映射位置, 而不是跳回章首。
    const previousMax = Math.max(0, horizontalPages.value.length - 1)
    const progress = previousMax > 0 ? horizontalPageIndex.value / previousMax : 0
    void rebuildHorizontalPages().then(() => {
      if (!isHorizontalPageMode.value) return
      // 与排版参数 watcher 同源: 未兑现的跨章回退落位优先(它才是用户此刻的意图),
      // 但只有真兑现了才让路, 否则照常按比例映射 —— 悬空的意图不该让 resize 失去定位。
      if (applyPendingPrevChapterLanding()) return
      if (pendingLegadoPageRestore.value) return
      horizontalPageIndex.value = readerPageIndexFromProgress(
        progress,
        horizontalPages.value.length,
      )
      syncHorizontalPageState()
    })
  }, 150)
}

function queueLoadedImagePagination(image: unknown) {
  if (!mounted || !isHorizontalPageMode.value || !(image instanceof HTMLImageElement) || !image.naturalWidth) return
  const src = image.currentSrc || image.src
  const size = `${image.naturalWidth}x${image.naturalHeight}`
  // 把解码后的真实尺寸登记给分页器: 重建分页时 DOM 是全新的, 新 img 还没解码,
  // naturalWidth 读不到, 没有这份缓存就只能按"没有尺寸"约束。
  rememberDecodedImageSize(src, image.naturalWidth, image.naturalHeight)
  if (loadedReaderImageSizes.get(src) === size) return
  // New page DOM fires load again even when its image is cached. Rebuild only
  // once per intrinsic size in this chapter, after the browser knows its width.
  loadedReaderImageSizes.set(src, size)
  scheduleHorizontalRebuild()
}

function handleReaderImageLoad(event: Event) {
  const image = event.target
  if (!(image instanceof HTMLImageElement)) return
  if (!isHorizontalPageMode.value) {
    settleReaderImageLayout(image)
    const container = scrollContainerRef.value
    invalidateReaderPageLayoutCache(container)
    // 图片落位会改变下文位置，页底被切断的那一行也跟着变；等排版稳定后再补裁剪。
    scheduleReaderPageBottomClipUpdate()
  }
  queueLoadedImagePagination(image)
}

function handleViewportChange() {
  syncViewportSize()
  checkMedia()
  updateReaderLineInset()
  // 视口尺寸变了，行盒与页起点都会重排，旧历史不能再用来回退。
  clearContinuousPageHistory(scrollContainerRef.value)
  lastContinuousPageTarget = null
  updateReaderPageBottomClip(scrollContainerRef.value)
  scheduleRestoreReadingPosition()
}

const currentFontFamily = computed(() => {
  const preset = fontPresets.find(p => p.value === config.value.fontFamily)
  if (preset) return preset.family
  if (config.value.fontFamily.startsWith('custom:')) {
    return `"${store.customFontFamily(config.value.fontFamily.slice('custom:'.length))}"`
  }
  return ''
})

/**
 * 当前章节是否来自本地 EPUB 的自带排版。
 *
 * 判据是后端 `local_epub_book.rs` 的 `CHAPTER_SCOPE_CLASS` 包裹类(两处必须一致):
 * 书源正文里也可能出现 `<style>`, 那些仍要走既有的书源清洗流程。
 */
const EPUB_SCOPE_CLASS = 'epub-chapter-content'

function isEpubChapterHtml(html: string) {
  return isLocalEpubBook(store.book) && html.includes(EPUB_SCOPE_CLASS)
}

/** 承载本地 EPUB 原书样式的 `<style>` 元素(整本书共用一份)。 */
const EPUB_STYLE_ELEMENT_ID = 'reader-epub-book-style'

/**
 * 把章节里的 `<style>` 取出并合并注入文档 head, 同时从正文中移除。
 *
 * 原书样式在导入时已按 `.epub-chapter-content` 作用域化, 因此放到 head 也只
 * 影响本章容器, 不会波及阅读器界面; 而留在正文里会被横向分页的 `inline` 分支
 * 包进 `<p>`, 有被 `Range.cloneContents` 切成半截 CSS 的风险。
 * 每章的内容相同, 按内容比对去重, 避免重复注入。
 */
function moveEpubStylesToHead(root: HTMLElement) {
  const styles = Array.from(root.querySelectorAll('style'))
  if (!styles.length) return
  const css = styles
    .map((style) => rewriteCssAssetUrls(style.textContent || ''))
    .filter(Boolean)
    .join('\n')
  styles.forEach((style) => style.remove())
  if (!css) return

  let element = document.getElementById(EPUB_STYLE_ELEMENT_ID) as HTMLStyleElement | null
  if (!element) {
    element = document.createElement('style')
    element.id = EPUB_STYLE_ELEMENT_ID
    document.head.appendChild(element)
  }
  if (element.textContent !== css) element.textContent = css
}

function formatChapterHtml(rawText: string) {
  if (!rawText) return ''
  const text = rawText
  // 本地 EPUB 自带排版: 章节 HTML 里内联了原书(已作用域化的)CSS, 图片也按原书
  // 比例排布。这里不能再走下面的书源清洗流程 —— 它会删掉 <style>、剥掉内联
  // 字号字体, 还会按阅读器设置重写每个 <p> 的 margin, 恰好把这些样式全部抵消。
  if (isEpubChapterHtml(text)) {
    const wrapper = document.createElement('div')
    // 后端导入时已做标签白名单；前端再清洗一次，防止解析失败的回退路径把
    // 原始 XHTML 直接送进 WebView。EPUB 需要保留 <style> 与 SVG，不能用
    // 书源那套 `html` profile。
    wrapper.innerHTML = sanitizeEpubChapterHtml(text)
    // 拆 EPUB 里用 <br> 分行的 <p>，避免朗读把整章当成一段。
    wrapper.innerHTML = splitExistingParagraphsAtBreaks(wrapper.innerHTML)
    // 原书样式从正文流里摘出来注入文档 head: 样式已按 `.epub-chapter-content`
    // 作用域化, 放在 head 同样只作用于本章容器; 留在正文里则会被分页逻辑当成
    // 内联内容包进 <p>, 一旦该页被切分, `Range.cloneContents` 会切出半截 CSS。
    moveEpubStylesToHead(wrapper)
    rewriteLocalEpubAssetSrcs(wrapper)
    applyEpubFirstLineIndent(wrapper)
    highlightSearchText(wrapper)
    return wrapper.innerHTML
  }
  const stripLeadingIndent = (line: string) => line.replace(/^[\u3000\u00A0 \t]+/, '')
  const wrapper = document.createElement('div')

  if (/<[a-z][\s\S]*>/i.test(text)) {
    // 先修书源图片里的字面量选项，再统一清洗。必须清洗在 `innerHTML` 之前：
    // 直接写入再清洗的话，`<img onerror>` 在解析阶段就已经可能触发。
    wrapper.innerHTML = sanitizeSourceChapterHtml(repairSourceImageHtml(text))
    normalizeSourceTypography(wrapper)
    const paragraphs = Array.from(wrapper.querySelectorAll('p')) as HTMLParagraphElement[]
    paragraphs.forEach((paragraph) => {
      const plainText = (paragraph.textContent || '').replace(/^[\u3000\u00A0 \t]+/, '').trim()
      const hasRenderableChildren = Boolean(paragraph.querySelector('img, br, ruby, table, ul, ol'))
      if (!plainText && !hasRenderableChildren) {
        paragraph.remove()
        return
      }
      paragraph.innerHTML = paragraph.innerHTML.replace(/^[\u3000\u00A0 \t]+/, '')
      paragraph.style.marginTop = '0'
      paragraph.style.marginBottom = `${config.value.paragraphSpacing}em`
      paragraph.classList.toggle('reader-indent', config.value.firstLineIndent)
    })
    // 章节里「有 <p>」不代表整章都成段: 一类书源只在插图下方给署名加一个
    // `<p>`, 正文主体仍是裸文本行。旧实现以 paragraphs.length 作二选一条件,
    // 于是只要出现任何一个 <p>, 剩余几十上百行裸文本就完全跳过分段处理,
    // 整章塌成一大段(issue #17 的截图正是这种章节)。
    // 现在按原顺序切段: 已有 <p> 原样保留, 其余片段各自重组, 见
    // utils/readerParagraph.splitParagraphsAroundExisting(已单测覆盖)。
    wrapper.innerHTML = splitParagraphsAroundExisting(wrapper.innerHTML, {
      spacingEm: config.value.paragraphSpacing,
      firstLineIndent: config.value.firstLineIndent,
    })
    // div/section 逐段排版的书源: 按块级边界切分行内流并重组成 <p>,
    // 让滚动与横向分页使用同一份段落结构(空广告占位 div 不能阻断整章拆分)。
    normalizeSourceParagraphBlocks(wrapper, {
      spacingEm: config.value.paragraphSpacing,
      firstLineIndent: config.value.firstLineIndent,
    })
  } else {
    wrapper.innerHTML = text
      .split(/\n/)
      .filter((line: string) => line.trim())
      .map((line: string) => {
        const shouldIndent = config.value.firstLineIndent
        const content = escapeHtmlText(stripLeadingIndent(line.trimEnd()))
        return `<p${shouldIndent ? ' class="reader-indent"' : ''} style="margin-top: 0; margin-bottom: ${config.value.paragraphSpacing}em;">${content}</p>`
      })
      .join('')
  }

  rewriteLocalEpubAssetSrcs(wrapper)
  processSourceImageOptions(wrapper)
  rewriteSourceImageUrls(
    wrapper,
    store.book?.origin || '',
    store.currentChapter?.url || '',
  )
  reserveImageSpace(wrapper)
  highlightSearchText(wrapper)
  return wrapper.innerHTML
}

// `,{json}` 解析与气泡处理见 utils/sourceImageOptions(已单测覆盖)
/**
 * 点击正文里的书源图片气泡(段评图标等): 执行 `,{json}` 里的 `click` 脚本。
 * 脚本在书源 jsLib 作用域运行(后端 `eval_source_click`), 因此插件函数可用;
 * 插件通常返回面板 HTML 或调用 `java.showBrowser` 弹面板。
 */
async function handleSourceImageClick(event: MouseEvent) {
  const target = event.target as HTMLElement | null
  const image = target?.closest?.('img[data-source-click]') as HTMLImageElement | null
  if (!image) return
  const script = image.dataset.sourceClick || ''
  const sourceUrl = store.book?.origin || ''
  if (!script || !sourceUrl) return

  // 阻止这次点击被阅读器的翻页/菜单逻辑继续处理
  event.preventDefault()
  event.stopPropagation()
  suppressNextTapUntil = Date.now() + 400

  const rawSrc = image.dataset.sourceRawSrc || image.getAttribute('src') || ''
  try {
    const outcome = await evalSourceClick({
      bookSourceUrl: sourceUrl,
      script,
      result: rawSrc,
      bookUrl: store.book?.bookUrl || '',
      chapterUrl: store.currentChapter?.url || '',
    })
    outcome.logs?.forEach((line) => sourceClickLog('脚本日志', line))
    if (outcome.showBrowser) {
      openSourceBrowserPanel(outcome.showBrowser)
    }
  } catch (error) {
    console.warn('[source-click] 执行失败', error)
    appStore.showToast(error instanceof Error ? error.message : '执行点击脚本失败', 'error')
  }
}

async function revealChapterTitle(
  targetIndex: number,
  behavior: ScrollBehavior = 'instant',
) {
  if (isHorizontalPageMode.value) return
  for (let attempt = 0; attempt < 4; attempt += 1) {
    await nextTick()
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
    if (store.currentIndex !== targetIndex) return

    let title: Element | null = null
    if (isContinuousMode.value) {
      const section = scrollContainerRef.value?.querySelector<HTMLElement>(
        `.continuous-chapter[data-chapter-index="${targetIndex}"]`,
      )
      title = section?.querySelector(':scope > .chapter-title') || null
    } else {
      const chapter = chapterTextRef.value?.closest('.chapter-content')
      title = chapter?.querySelector(':scope > .chapter-title') || null
    }
    if (title instanceof HTMLElement) {
      title.scrollIntoView({ block: 'start', behavior })
      return
    }
  }
}

async function scrollToLocalEpubAnchor(targetIndex: number, anchorId: string) {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    await nextTick()
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
    if (store.currentIndex !== targetIndex) continue
    const root = isContinuousMode.value
      ? scrollContainerRef.value?.querySelector<HTMLElement>(
          `.chapter-text[data-chapter-index="${targetIndex}"]`,
        )
      : chapterTextRef.value
    if (!root) continue
    const anchor = Array.from(root.querySelectorAll<HTMLElement>('[id], [name]'))
      .find((element) => (
        element.getAttribute('id') === anchorId
        || element.getAttribute('name') === anchorId
      ))
    if (anchor) {
      if (!isHorizontalPageMode.value && anchorStartsReaderContent(root, anchor)) {
        await revealChapterTitle(targetIndex, 'smooth')
        return
      }
      anchor.scrollIntoView({ block: 'start', behavior: 'smooth' })
      return
    }
  }
}

async function handleLocalEpubLinkClick(event: MouseEvent) {
  const target = event.target as HTMLElement | null
  const link = target?.closest?.('a[data-epub-chapter-index]') as HTMLAnchorElement | null
  if (!link || !scrollContainerRef.value?.contains(link)) return

  const targetIndex = Number(link.dataset.epubChapterIndex)
  if (!Number.isInteger(targetIndex) || targetIndex < 0 || targetIndex >= store.chapters.length) {
    return
  }
  event.preventDefault()
  event.stopPropagation()
  suppressNextTapUntil = Date.now() + 600

  const anchorId = link.dataset.epubAnchor || ''
  try {
    if (targetIndex !== store.currentIndex) {
      await jumpFromCatalog(targetIndex)
    }
    if (anchorId) await scrollToLocalEpubAnchor(targetIndex, anchorId)
  } catch (error) {
    console.warn('[epub-link] 跳转失败', error)
    appStore.showToast('章节跳转失败', 'error')
  }
}

/**
 * 把章节里 `/reader3/localEpubAsset?...` 形式的资源地址改写成自定义协议地址
 * (`${readerOrigin}/epub?...`)。
 *
 * 三处都要改写: `<img src>`、封面页用的 SVG `<image xlink:href>`、以及内联
 * `<style>` 里 `url()` 引用的背景图。只处理 `<img>` 会让封面页和带背景图的
 * 页面整块 404。
 */
function rewriteLocalEpubAssetSrcs(root: HTMLElement) {
  root.querySelectorAll('img').forEach((image) => {
    const src = image.getAttribute('src') || ''
    const next = toReaderAssetUrl(src)
    if (next !== src) image.setAttribute('src', next)
  })

  // SVG `<image>`: `xlink:href` 在 HTML 解析下会被放进 xlink 命名空间,
  // 直接读 `getAttribute('xlink:href')` 未必命中, 两种读法都试一遍。
  root.querySelectorAll('image').forEach((element) => {
    const xlinkNs = 'http://www.w3.org/1999/xlink'
    const xlinkHref = element.getAttributeNS(xlinkNs, 'href')
      || element.getAttribute('xlink:href')
    if (xlinkHref) {
      const next = toReaderAssetUrl(xlinkHref)
      if (next !== xlinkHref) {
        element.setAttributeNS(xlinkNs, 'xlink:href', next)
        element.setAttribute('xlink:href', next)
      }
    }
    const href = element.getAttribute('href')
    if (href) {
      const next = toReaderAssetUrl(href)
      if (next !== href) element.setAttribute('href', next)
    }
  })

  root.querySelectorAll('style').forEach((style) => {
    const css = style.textContent || ''
    const next = rewriteCssAssetUrls(css)
    if (next !== css) style.textContent = next
  })
}

function highlightSearchText(root: HTMLElement) {
  if (!showSearch.value || !searchQuery.value) return
  const regex = new RegExp(escapeRegExp(searchQuery.value), 'gi')
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const parent = node.parentElement
      if (!parent || ['MARK', 'SCRIPT', 'STYLE'].includes(parent.tagName)) {
        return NodeFilter.FILTER_REJECT
      }
      regex.lastIndex = 0
      return regex.test(node.textContent || '') ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT
    },
  })
  const nodes: Text[] = []
  while (walker.nextNode()) {
    nodes.push(walker.currentNode as Text)
  }
  nodes.forEach((node) => {
    const value = node.textContent || ''
    regex.lastIndex = 0
    const fragment = document.createDocumentFragment()
    let cursor = 0
    for (const match of value.matchAll(regex)) {
      const index = match.index ?? 0
      if (index > cursor) {
        fragment.appendChild(document.createTextNode(value.slice(cursor, index)))
      }
      const mark = document.createElement('mark')
      mark.className = 'search-highlight'
      mark.textContent = match[0]
      fragment.appendChild(mark)
      cursor = index + match[0].length
    }
    if (cursor < value.length) {
      fragment.appendChild(document.createTextNode(value.slice(cursor)))
    }
    node.parentNode?.replaceChild(fragment, node)
  })
}

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function escapeHtmlText(value: string) {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

function renderChapterHtml(rawText: string) {
  return formatChapterHtml(store.processContentForDisplay(rawText || ''))
}

/** 本地 PDF 的章节正文是逐页占位元素, 原样注入后交给 pdf.js 绘制。 */
const isPdfPageChapter = computed(
  () => isPdfBook(store.book) && (store.displayContent || '').includes(PDF_PAGE_ATTR),
)

const formattedContent = computed(() => {
  if (isPdfPageChapter.value) return store.displayContent || ''
  // 卷标题章（`第一卷` 之类）没有正文。**不要**在这里再渲染一次标题：
  // 模板顶部已经有 `.chapter-title` 显示章名，多画一个居中大字就是同一个
  // 标题连着出现两遍（issue #33 截图）。卷章只需要"正文区为空"这一件事，
  // 顶部的章名与普通章节保持一致，读者对目录位置的心智模型也一致。
  return formatChapterHtml(store.displayContent || '')
})

/** 上一章 PDF 页渲染的释放函数: 换章/卸载时必须调用, 否则 canvas 与文档常驻 */
let disposePdfPages: (() => void) | null = null

/** 每次发起渲染自增: 只有最后一次调用的结果才允许落到 DOM 上 */
let pdfRenderToken = 0

/**
 * 把当前章的 PDF 页占位元素绘制成 canvas。
 *
 * 必须等 DOM 把 `formattedContent` 渲染完才有占位元素可画, 所以走 nextTick。
 * 换章时先释放上一章的渲染结果, 否则 canvas 与整本 PDF 的文档会一直常驻
 * (大书整本几十兆字节)。
 */
async function renderPdfPagesIfNeeded() {
  const token = ++pdfRenderToken
  disposePdfPages?.()
  disposePdfPages = null
  if (!isPdfPageChapter.value || !store.book) return
  await nextTick()
  // 这一拍里可能已经换过章 (正文监听是异步派发的): 过期的调用不能再画,
  // 否则旧章的页会画进新章的容器。
  if (token !== pdfRenderToken) return
  const container = chapterTextRef.value
  if (!container) return
  const book = store.book
  const contentSnapshot = store.displayContent
  try {
    const dispose = await renderPdfChapterPages(
      container,
      book,
      () => token !== pdfRenderToken || store.displayContent !== contentSnapshot,
    )
    if (token !== pdfRenderToken) {
      // 渲染期间又发起了新的渲染: 这一份结果作废, 连同已画的 canvas 一起释放
      dispose()
      return
    }
    disposePdfPages = dispose
  } catch {
    // PDF 读取或解析失败: 占位框会留下空白页, 不阻塞换章
    if (token === pdfRenderToken) disposePdfPages = null
  }
}

const {
  horizontalPageIndex,
  horizontalPageStep,
  horizontalPageStepStyle,
  horizontalTextWidth,
  horizontalPages,
  horizontalLastPageStart,
  isHorizontalPagesStale,
  rebuildHorizontalPages,
  updateHorizontalMetrics,
  alignHorizontalToNearestPage,
  resetHorizontalPagePosition,
} = useHorizontalPaging(
  store,
  computed(() => ({
    fontSize: config.value.fontSize,
    fontWeight: config.value.fontWeight,
    lineHeight: config.value.lineHeight,
    pageWidth: config.value.pageWidth,
    pageVerticalPadding: config.value.pageVerticalPadding,
    paragraphSpacing: config.value.paragraphSpacing,
    firstLineIndent: config.value.firstLineIndent,
  })),
  currentFontFamily,
  formattedContent,
  isHorizontalPageMode,
  scrollContainerRef,
)

/** 只有即将参与滑动的那几页才提升为独立合成层。
 *
 *  `will-change: transform` 会让元素**常驻**一个自己的光栅层。给每一页都加上它,
 *  一章几十页时就是「视口大小 × 页数」的显存/纹理开销(1470×893×4B ≈ 5MB/页),
 *  长章节下远超预算。而一次翻页真正要动起来的只有当前页与它的邻居, 其余页都
 *  在裁剪区外, 交给浏览器按普通内容处理即可。 */
function horizontalPageWillChange(pageIndex: number) {
  const distance = Math.abs(pageIndex - horizontalPageIndex.value)
  return distance <= 1 ? 'transform' : 'auto'
}

/** 第 `pageIndex` 页在当前页索引下的位移。
 *
 *  这里**每页各自平移**, 而不是把整章所有页排成一条超宽横带、再平移那条带:
 *  后者会让 `.horizontal-pages` 变成一个「页数 × 屏宽」的巨型合成层(实测 10 页
 *  在 1174 宽窗口下是 14675×897 设备像素)。Chromium 对这种尺寸只能分块光栅,
 *  且**换章时不会可靠地让旧块失效** —— 屏幕上会残留上一章同一页码位置的文字
 *  位图, 它不属于 DOM(无法选中), 改窗口大小或重进阅读页重建层后才消失。
 *  现在布局宽度恒为一页, 每页各自是一个独立的小层, 不存在需要分块的超宽层。 */
function horizontalPageTransform(pageIndex: number) {
  // 一屏恰好一页: 让第 pageIndex 页落到视口, 它要移动 (当前页 - 自己) 个屏宽。
  const step = Math.max(1, horizontalPageStep.value)
  const offset = (pageIndex - horizontalPageIndex.value) * step
  return `translate3d(${offset}px, 0, 0)`
}
/** 一次跨过很多页时, 给新画面的淡入时长。跨章不做长距离滑动, 只留一个短促分界。 */
const HORIZONTAL_JUMP_FADE_MS = 150

/** 置位期间 transform 不吃过渡, 大跨度跳变靠它瞬时定位(见 beginHorizontalJump)。 */
const horizontalJumpInProgress = ref(false)
/** 翻页位移期间暂时关闭正文选择，防止旧页合成层继续绘制原生选区高亮。 */
const horizontalPageTurnInProgress = ref(false)
let horizontalPageTurnTimer: number | null = null
/** 连续跳变(如快速连翻两章)的令牌: 只有最后一次置位有权解除瞬时状态。 */
let horizontalJumpToken = 0
/** 进行中的淡入。连续跳变时先取消上一个: 两个 opacity 动画叠在同一元素上, 后者接管时
 *  会从 0 重新开始, 画面先闪一下黑再淡入。 */
let horizontalJumpFade: Animation | null = null

/** 跨页跳变时给画面一个短促淡入。
 *
 *  用 Web Animations 而不是 class + CSS 动画: 每次调用都是独立动画, 连续跨章时天然
 *  可重入, 不必管理"移除 class → 强制重排 → 加回 class"的重触发时序。
 *  淡入**不长于**「动画时长」: 该设置是用户对动效快慢的整体意愿, 把它调到 60ms 的人
 *  不该在这里又收到 150ms。设为关闭(0)时不做任何动效; 动效偏好为"减少动态效果"时
 *  同样跳过(global.css 已把 CSS 过渡压到近 0, 这里保持一致)。 */
function playPageJumpFade() {
  const duration = Number(config.value.animateDuration) || 0
  if (duration <= 0) return
  const element = chapterTextRef.value
  if (!element) return
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
  horizontalJumpFade?.cancel()
  horizontalJumpFade = element.animate(
    [{ opacity: 0 }, { opacity: 1 }],
    { duration: Math.min(HORIZONTAL_JUMP_FADE_MS, duration), easing: 'ease-out' },
  )
}

/** 开始一次"一次性跨过很多页"的跳变: 瞬时定位, 跨章时再补一个短促淡入。
 *
 *  `fade` 只对**换章**为真。其它大跨度跳变(搜索跳转、位置恢复、改排版或窗口尺寸后按
 *  进度重新映射、图片加载完成后的重分页)同样要瞬时定位 —— 滑过去只是同一片飞速闪动;
 *  但它们不是"翻到了另一章", 不该有分界感。尤其图片加载完成与窗口 resize 这类用户
 *  没有主动触发、甚至未必察觉的重建, 每次都淡入会变成莫名其妙的闪烁。 */
function beginHorizontalJump(fade: boolean) {
  const token = ++horizontalJumpToken
  horizontalJumpInProgress.value = true
  // 位移必须先用 0ms 真正绘制一次, 之后才能恢复时长: 若同帧就恢复, 浏览器会拿恢复后的
  // 时长去补间这次尚未绘制的位移, 又滑成一片。两帧足以覆盖一次绘制。
  window.requestAnimationFrame(() => {
    // 先注册解除链再启动淡入: 淡入万一抛出, 置位也不会永久留在 true 上 —— 那会让
    // 之后**所有**翻页都失去滑动过渡。
    window.requestAnimationFrame(() => {
      // 期间又发生一次跳变时, 由那次(更新的 token)负责解除, 这里让路。
      if (token === horizontalJumpToken) horizontalJumpInProgress.value = false
    })
    // 淡入推迟到这一拍: 换章的分页是异步重建的, 若在索引变化的那一刻就开动画, 等浏览器
    // 真正绘出首帧时它已经跑掉一段, 短促的淡入只剩一个看不见的尾巴。放在这里, 首帧
    // 绘制时 opacity 恰好从 0 开始, 而新章的页数组也已就位(重建在微任务里完成)。
    if (fade) playPageJumpFade()
  })
}

/** 索引**一次跨过很多页**时不做长距离滑动。
 *
 *  滑动过渡的时长取自「动画时长」, 与这次跨了多少页无关: 步长 ±1 是正常翻页, 而一次
 *  跨过很多页时, 同一个时长里就会**飞速滑过一整章** —— 用户看到的正是"快速翻过了很多页"。
 *  这类跳变一律瞬时定位, 逐页翻(±1)不受影响。
 *
 *  注意**换章不能只靠这里的差值判断**: 本章只有 2 页时末页索引是 1, 清 0 的差值恰好
 *  为 1 会落进下面的 `<= 1` 盲区, 所以换章由 store.currentIndex 的 watcher 显式置位,
 *  淡入也只在那边给。 */
watch(horizontalPageIndex, (next, previous) => {
  if (!isHorizontalPageMode.value) return
  clearSelectionBeforePageTurn()
  if (Math.abs(next - previous) <= 1) return
  beginHorizontalJump(false)
  // flush 必须是 sync: 置位要早于任何一次渲染读取 horizontalPageTransitionDuration,
  // 否则这次跳变已经按旧时长(«动画时长», 默认 300ms)绘制出去, 大跨度滑动照样发生。
  // pre(默认) 与渲染 effect 的执行先后取决于两边 id, 不足以依赖。
}, { flush: 'sync' })

const horizontalPageTransitionDuration = computed(() => {
  // 大跨度跳变(跨章等)瞬时到位, 不做滑动 —— 见上方 watch。
  if (horizontalJumpInProgress.value) return '0ms'
  const duration = Number(config.value.animateDuration) || 0
  if (duration <= 0) return '0ms'
  return `${duration}ms`
})

function beginHorizontalPageTurnGuard() {
  if (!isHorizontalPageMode.value) return
  if (isDraggingSelection()) return
  if (horizontalPageTurnTimer !== null) {
    window.clearTimeout(horizontalPageTurnTimer)
  }
  horizontalPageTurnInProgress.value = true
  const duration = Number(config.value.animateDuration) || 0
  horizontalPageTurnTimer = window.setTimeout(() => {
    horizontalPageTurnTimer = null
    horizontalPageTurnInProgress.value = false
  }, duration + 80)
}

/** 把某个搜索命中的高亮定位到视野内 —— 左右分页下就是"换到它所在的那一页"。
 *
 *  为什么不能沿用 scrollIntoView: 分页画面由 `.horizontal-pages` 的 transform 加
 *  页索引驱动, 滚动容器是 overflow: hidden、没有可滚动空间, scrollIntoView 在这里
 *  是空操作 —— 这就是"左右分页下搜索结果点了不动"的根因。定位必须落到页索引上,
 *  与位置恢复(Legado 进度)走同一条路径。
 *
 *  只有**用户明确跳转**(点结果项/上一条/下一条/回车)才允许改页索引: 换章、改排版
 *  与逐字输入也会重算匹配, 那些场景改索引会把读者从正在读的位置拽走(关键词在章首
 *  出现时就是"跳回本章第一页")。见 SearchLocateOptions。
 *
 *  换章跳转时 `horizontalPages` 还是上一章的切片, 直接按它定位会把读者送到别章的
 *  某一页; 所以分页过期就先重建, 再在正确的分页上找页。`target` 为 null 是常规
 *  情况之一(刚输入关键词时 DOM 里还没有高亮, 高亮要等重建后才出现), 此时只按
 *  序号定位。 */
async function locateSearchMatch(
  target: HTMLElement | null,
  matchIndex: number,
  options: SearchLocateOptions,
) {
  if (!isHorizontalPageMode.value) {
    if (options.explicit) target?.scrollIntoView({ block: 'center', behavior: 'smooth' })
    return
  }
  // 分页渲染的是快照, 高亮变了就得重建, 否则新关键词在正文里根本没有标记。这一步
  // 与是否显式跳转无关; 但它只替换页内容, 不改页索引。
  if (isHorizontalPagesStale()) {
    await rebuildHorizontalPages()
    // 重建只换了 horizontalPages 数据, v-for 渲染要等这一拍。
    await nextTick()
  }
  if (!options.explicit) return
  const container = scrollContainerRef.value
  if (!container) return
  // 分页重建会把正文节点整个换掉, 传进来的元素可能已脱离文档; 那种情况下按序号
  // 取当前 DOM 里同一次命中。分页只做切片, 高亮的先后顺序与搜索结果一致。
  const marks = container.querySelectorAll<HTMLElement>('.search-highlight')
  const anchor = target?.isConnected ? target : marks[matchIndex]
  const page = anchor?.closest('.horizontal-page') as HTMLElement | null
  if (!page) return
  const pages = Array.from(container.querySelectorAll('.horizontal-page')) as HTMLElement[]
  const pageIndex = pages.indexOf(page)
  if (pageIndex < 0) return
  horizontalPageIndex.value = clampReaderPageIndex(pageIndex, pages.length)
  container.scrollTo({ left: 0, behavior: 'auto' })
  syncHorizontalPageState()
}
const {
  continuousChapters,
  continuousLoadingNext,
  continuousLoadingPrev,
  previousAutoLoadArmed,
  suppressContinuousSync,
  syncContinuousChapterHtml,
  getContinuousChapter,
  setContinuousActiveChapter,
  initializeContinuousChapters,
  syncContinuousToStoreState,
  loadContinuousNext,
  loadContinuousPrev,
  preloadContinuousAhead,
  armPreviousAutoLoad,
  getContinuousSections,
  scrollToContinuousChapter,
  scheduleContinuousPrune,
  clearContinuousChapters,
  disposeContinuousReading,
} = useContinuousReading(
  store,
  renderChapterHtml,
  isContinuousMode,
  hideReadChaptersMode,
  scrollContainerRef,
)

/** 是否该预加载下一章: 到达倒数第二页就算到(与纵向滚动模式的「提前一屏」一致)。 */
function shouldPreloadNextChapter() {
  if (!config.value.enablePreload) return false
  return horizontalPageIndex.value >= horizontalLastPageStart.value - 1
}

function syncHorizontalPageState() {
  const maxPage = Math.max(0, horizontalPages.value.length - 1)
  const progress = maxPage <= 0 ? 1 : horizontalPageIndex.value / maxPage
  store.setChapterScrollProgress(progress)
  if (shouldPreloadNextChapter()) {
    store.preloadAroundChapter(store.currentIndex)
  }
  scheduleSaveReadingPosition()
  serverProgressAutoSaveScheduler.schedule()
}

async function pageForward() {
  const container = scrollContainerRef.value
  if (!container) return
  beginHorizontalPageTurnGuard()
  const clearAfterPageTurn = () => {
    clearSelectionAfterPageTurn((Number(config.value.animateDuration) || 0) + 80)
  }
  clearSelectionBeforePageTurn()
  if (isHorizontalPageMode.value) {
    // 一屏恰好一页, 所以步进量是 1 页。
    const lastPage = horizontalLastPageStart.value
    if (horizontalPageIndex.value >= lastPage) {
      await nextChapter()
      return
    }
    horizontalPageIndex.value = Math.min(lastPage, horizontalPageIndex.value + 1)
    container.scrollTo({ left: 0, behavior: 'auto' })
    syncHorizontalPageState()
    clearAfterPageTurn()
    return
  }
  if (container.scrollTop + container.clientHeight >= container.scrollHeight - 10) {
    clearReaderPageBottomClip(true)
    await nextChapter()
    return
  }
  scrollPageToDirection(container, 'forward')
}

async function pageBackward() {
  const container = scrollContainerRef.value
  if (!container) return
  beginHorizontalPageTurnGuard()
  const clearAfterPageTurn = () => {
    clearSelectionAfterPageTurn((Number(config.value.animateDuration) || 0) + 80)
  }
  clearSelectionBeforePageTurn()
  if (isHorizontalPageMode.value) {
    if (horizontalPageIndex.value <= 0) {
      // 跨到上一章时要把落点定在**上一章末页**。不标记的话 prevChapter 会走
      // scrollToTop 把索引清 0 —— 新章第 0 页是标题页, 于是往前翻看起来像没动
      // (用户反馈的正是这个: 翻上一页还是标题页), 再翻一次又进了更上一章。
      markLandOnPrevChapterLastPage()
      await prevChapter()
      return
    }
    horizontalPageIndex.value = Math.max(0, horizontalPageIndex.value - 1)
    container.scrollTo({ left: 0, behavior: 'auto' })
    syncHorizontalPageState()
    clearAfterPageTurn()
    return
  }
  if (container.scrollTop <= 10) {
    clearReaderPageBottomClip(true)
    await prevChapter()
    return
  }
  scrollPageToDirection(container, 'backward')
}

/** 声明"这次进上一章要落在末页"。只在左右分页下的跨章回退调用。 */
function markLandOnPrevChapterLastPage() {
  const targetIndex = store.currentIndex - 1
  if (targetIndex < 0) return
  pendingPrevChapterLandingIndex = targetIndex
}

function clearPendingPrevChapterLanding() {
  pendingPrevChapterLandingIndex = null
}

/** 分页重建完成后，把"跨章回退"的落位意图兑现。
 *
 *  为什么必须异步兑现: 换章后 `horizontalPages` 还是**上一章**的分页结果, 索引
 *  此刻写任何值都会被 `store.currentIndex` watcher 的 resetHorizontalPagePosition()
 *  清成 0, 而真正的分页要等正文到达后由 rebuildHorizontalPages() 重建。所以这里只在
 *  每次重建完成后判定一次, 命中就把索引放到末页。
 *
 *  返回值 = **本次是否真的兑现了落位**。调用方据此决定要不要让路: 只有返回 true
 *  才说明位置已经由意图决定, 否则必须继续走各自的默认逻辑 —— 否则一次加载失败
 *  留下的悬空意图会让排版/resize 的比例映射永久失效(见调用点)。
 *
 *  位置恢复的干扰已在标记处排除: 跨章回退调用的是 prevChapter() 而非 jumpFromCatalog,
 *  没有 markSkipPositionRestore, 但 loadSavedReadingPosition 只在章节切到**已存进度
 *  所在章**时才产出 pending, 回退到上一章时它的 chapterIndex 与 currentIndex 不符,
 *  恢复逻辑自己会放弃。 */
function applyPendingPrevChapterLanding(): boolean {
  if (pendingPrevChapterLandingIndex === null) return false
  // 意图只在"等目标章就绪"的窗口内有效: 目标章本身, 或还没切过去的上一章(加载中)。
  // 其它索引说明用户已经去了别处(又跳章了/回退失败), 立刻作废 —— 留着它会在之后
  // 某次无关的重建(调字号、resize)里被兑现, 把用户送到别章的末页。
  if (store.currentIndex !== pendingPrevChapterLandingIndex
    && store.currentIndex !== pendingPrevChapterLandingIndex + 1) {
    clearPendingPrevChapterLanding()
    return false
  }
  const landing = readerLandingPageIndexAfterPrevChapter({
    intentIndex: pendingPrevChapterLandingIndex,
    currentIndex: store.currentIndex,
    loading: store.loading,
    totalPages: horizontalPages.value.length,
  })
  // 还不能兑现(正文没到/页数还是旧章的): 保留意图, 让调用方继续走默认逻辑。
  if (landing === null) return false
  clearPendingPrevChapterLanding()
  // 落位也是换章, 而且页数少的章节会落进按差值判断的盲区(上一章只有 2 页时索引 0→1,
  // 差值恰好为 1)。这里显式置位, 保证这次跳变同样瞬时到位。
  // 不重复淡入: 本次换章已经在 currentIndex 的 watcher 里起过一次淡入, 再起一次会让
  // 画面淡两次。
  beginHorizontalJump(false)
  horizontalPageIndex.value = landing
  syncHorizontalPageState()
  return true
}

// Navigation
/** 顶栏「返回」文案，跟随进入阅读页前的页面变化。 */
const backLabel = computed(() => resolveReaderReturnLabel())
/** 打开失败页的退出按钮文案。 */
const backActionText = computed(() => {
  if (backLabel.value === '首页') return '返回书架'
  if (backLabel.value === '返回') return '返回'
  return `返回${backLabel.value}`
})

/** 退出阅读页：回到进入前那一页；用 replace 避免阅读页留在历史里。 */
function exitReader() {
  captureProgressForSync()
  try {
    sessionStorage.setItem('reader-skip-offline-restore', '1')
  } catch {
    // Ignore unavailable session storage; navigation should still work.
  }
  router.replace(resolveReaderReturnPath())
}

/**
 * 本地 EPUB 的首行缩进。
 *
 * 问题: 阅读器有一条兜底 `.chapter-text p { text-indent: 0 }`, 特异性(含 scoped
 * 属性选择器)高于原书样式 `.epub-chapter-content p { text-indent: 2em }`, 于是原书
 * 写的段首缩进被静默清零 —— 这就是"EPUB 里首行缩进不生效"。
 *
 * 分两种阅读模式, 因为两者的 DOM 形态不同:
 *
 * 1. **上下滑动**: 章节按原样渲染, `.epub-chapter-content` 容器还在, 原书样式能
 *    命中。此时唯一要做的就是把阅读器兜底的特异性让开(见样式表 `:where(...)`),
 *    原书排版自然恢复 —— 包括 `p.foot`/`.sign` 这些刻意 `text-indent:0` 的例外段。
 *
 * 2. **左右翻页**: 分页器必须把容器展开成文本块才能测量切页(见
 *    useHorizontalPaging 的 buildHorizontalBlocks), 容器随之消失, 原书选择器一条
 *    都匹配不上。这时只能由阅读器补缩进 —— 复用既有的 `reader-indent` 类:
 *    分页器的 normalizeParagraphHtml 会把它转成内联 `text-indent:2em`, 而拆分
 *    跨页段落时又会自动去掉续接段的缩进, 全程不需要改分页代码。
 *
 *    代价: 分页模式下无法区分原书的例外段(脚注/题记), 它们也会被缩进。这是
 *    已知取舍 —— 分页模式下原书的其它排版本来就已经失效, 统一缩进至少让正文
 *    可读, 不会比现状更糟。
 *
 * 用户关闭开关时, 两种模式都只需给容器打上 `reader-no-indent`, 由样式表统一清零。
 */
const EPUB_NO_INDENT_CLASS = 'reader-no-indent'

/** 有文字的 EPUB 正文段落: 用于把原书 line-height 拉回阅读器设置。 */
const EPUB_PROSE_LINE_HEIGHT_CLASS = 'reader-prose-line-height'

/** 分页模式下用来请求"首行缩进"的类(与书源正文共用, 分页器已认识它)。 */
const READER_INDENT_CLASS = 'reader-indent'

/** 给正文块打上行高标记并直接引用 `.chapter-text` 上的 `--reader-line-height`。
 *
 *  用变量而不是 `inherit`: 原书经常给外层 div 写 `line-height:130%`(遮天就是
 *  body/p/div 三条都写), `inherit` 只会拿到最近父元素的值, 仍然是原书行高。
 *  变量直接取阅读器设置, 不依赖父链; 改行高时也不需要重算章节 HTML。 */
function markEpubProseLineHeight(element: HTMLElement) {
  element.classList.add(EPUB_PROSE_LINE_HEIGHT_CLASS)
  element.style.setProperty('line-height', 'var(--reader-line-height)', 'important')
}

/** 元素是否有直接文字节点(不含子元素里的文字)。 */
function hasDirectText(element: HTMLElement): boolean {
  return Array.from(element.childNodes).some(
    (node) => node.nodeType === Node.TEXT_NODE && (node.textContent || '').trim() !== '',
  )
}

function applyEpubFirstLineIndent(root: HTMLElement) {
  const container = root.classList.contains(EPUB_SCOPE_CLASS)
    ? root
    : root.querySelector<HTMLElement>(`.${EPUB_SCOPE_CLASS}`)
  if (!container) return
  const enabled = config.value.firstLineIndent
  // 关闭: 容器打标记, 由样式表统一清零; 段落本身也写内联 !important 0,
  // 保证分页测量端和实际页都不会再套用原书缩进。
  container.classList.toggle(EPUB_NO_INDENT_CLASS, !enabled)
  // 开启: 不能只依赖原书 CSS —— 很多 EPUB(例如只有 margin、没有 text-indent 的
  // 排版)本身根本不缩进, 用户打开开关后会以为什么都没发生。手机端
  // EpubDirectDocumentBuilder 是给正文段落打标记后用 `!important` 强制缩进,
  // 这里照做: p 和 div/section 等叶级段落都加类并写内联值。
  // 内联值同时解决左右分页: 测量容器在 .chapter-text 作用域外, 只靠类的话
  // 实际页缩进、测量端不缩进, 行宽会不一致。
  const paragraphs = Array.from(
    container.querySelectorAll<HTMLElement>('p, div, section, article, blockquote, center'),
  )
  paragraphs.forEach((element) => {
    if (!(element.textContent || '').trim()) return
    if (element.tagName !== 'P') {
      if (!SOURCE_PARAGRAPH_BLOCK_TAGS.has(element.tagName)) return
      // 容器不缩进, 只处理直接承载正文的叶级块。
      if (element.querySelector(PARAGRAPH_BLOCK_DESCENDANT_SELECTOR)) return
    }
    element.classList.toggle(READER_INDENT_CLASS, enabled)
    // 行高同理: 原书把 line-height 写在段落/包装 div 的类上会压过阅读器设置。
    markEpubProseLineHeight(element)
    // 开启写 2em; 关闭写 !important 的 0。都用内联 !important, 不只是为了压原书
    // —— 左右分页的测量容器不在 scoped 作用域里, 只靠 `.reader-no-indent` 那条
    // CSS 时测量端仍会套用原书缩进, 实际页却被清零, 行宽对不上。内联值两边都看得到。
    if (enabled) element.style.setProperty('text-indent', '2em', 'important')
    else element.style.setProperty('text-indent', '0', 'important')
  })
  // 列表项、表格单元格、代码块、图注等也可能直接承载正文; 书源 CSS 如果给
  // li/td/pre 单独写了 line-height, 不标记的话这些区域的段落行高仍然调不动。
  // 同时兜住「容器里既有 p 又有直接文字」的畸形排版: 这种 div 在第一轮会被
  // 当成容器跳过, 但直接文字仍继承原书的 line-height。
  const otherBlocks = Array.from(
    container.querySelectorAll<HTMLElement>(
      'div, section, article, blockquote, center, li, td, th, dd, dt, pre, figcaption, caption, address',
    ),
  )
  otherBlocks.forEach((element) => {
    if (!(element.textContent || '').trim()) return
    if (hasDirectText(element) || !element.querySelector(PARAGRAPH_BLOCK_DESCENDANT_SELECTOR)) {
      markEpubProseLineHeight(element)
    }
  })
  // 有些 EPUB 把整段文字塞在 p > span(或 font/b 等内联标签)里, 并给 span 单独
  // 写 line-height; p 上的行高管不到这个内联盒, 字号大的 span 会把行距撑住。
  // 只处理直接带文字的内联标签, 标题内的内联标签跳过, 保持标题自己的行高。
  const inlineTextCarriers = Array.from(
    container.querySelectorAll<HTMLElement>(
      'span, a, b, strong, em, i, u, font, small, mark, sub, sup, code, kbd, samp, var, cite, q, abbr, time, label, ruby, rb, rt, rp',
    ),
  )
  inlineTextCarriers.forEach((element) => {
    if (!hasDirectText(element)) return
    if (element.closest('h1, h2, h3, h4, h5, h6')) return
    markEpubProseLineHeight(element)
  })
}

/** 书源正文里可能直接承载正文的块级标签。
 *
 *  手机端 TextChapterLayout 用 isHtmlBlock 把 div/section 等块级元素一律当作
 *  段落边界, 所以 div 分段的书源也能拿到段距和首行缩进。这里取同样的常用子集;
 *  标题、表格、列表有自己的排版, 不套段落间距。 */
const SOURCE_PARAGRAPH_BLOCK_TAGS = new Set(['DIV', 'SECTION', 'ARTICLE', 'BLOCKQUOTE', 'CENTER'])

/** 块级后代: 只要命中一个, 当前元素就是容器而不是段落, 不能补 margin。 */
const PARAGRAPH_BLOCK_DESCENDANT_SELECTOR = [
  'p', 'div', 'section', 'article', 'blockquote', 'center',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'table', 'thead', 'tbody', 'tr', 'td', 'th',
  'ul', 'ol', 'li', 'pre', 'figure', 'figcaption', 'hr',
].join(', ')

function normalizeSourceTypography(root: HTMLElement) {
  root.querySelectorAll('style, link[rel="stylesheet"]').forEach((element) => element.remove())
  const typographyProperties = [
    'font',
    'font-size',
    'font-family',
    'line-height',
  ]

  root.querySelectorAll<HTMLElement>('*').forEach((element) => {
    if (element.tagName === 'FONT') {
      element.removeAttribute('size')
      element.removeAttribute('face')
    }
    typographyProperties.forEach((property) => element.style.removeProperty(property))
    if (!element.getAttribute('style')?.trim()) {
      element.removeAttribute('style')
    }
  })
}

function handlePageHide() {
  persistReadingProgressKeepalive()
}

function handleBeforeUnload() {
  persistReadingProgressKeepalive()
}

function handleVisibilityChange() {
  if (document.visibilityState !== 'hidden') return
  persistReadingProgressTemporaryKeepalive()
}

function persistReadingProgressKeepalive() {
  captureProgressForSync()
  readerProgressExitSaver.flushKeepalive()
}

function persistReadingProgressTemporaryKeepalive() {
  captureProgressForSync()
  readerProgressExitSaver.flushTemporaryKeepalive()
}

/** 页面隐藏或离开前，先把实际视口位置写回阅读状态。
 *
 *  左右分页模式**跳过**: 那里的进度由 `syncHorizontalPageState()` 在每次翻页时
 *  写进 store(进度 = 页索引 / 末页索引), 已经是权威值。而 `handleScroll` 要用
 *  `updateHorizontalMetrics()` + `clampReaderPageIndex()` 重新推一遍 —— 退出瞬间
 *  容器尺寸/分页可能正在变化, 推出来的页索引会比实际小一页, 于是把用户刚读到的
 *  位置改小; 下次打开就落在前一页(症状: "退出一页、重开少读一页")。 */
function captureProgressForSync() {
  if (!scrollContainerRef.value || !store.book || store.loading) return
  if (isHorizontalPageMode.value) return
  handleScroll()
  // handleScroll 只是把进度压进节流队列；离开页面时后面的落盘/上报读的是
  // store 里的值，必须当场兑现，否则最后 100ms 的滚动会丢。
  flushScrollProgress()
}

async function jumpToRenderedContinuousChapter(targetIndex: number) {
  const chapter = getContinuousChapter(targetIndex)
  if (!chapter) return false

  // 主动跳章不是翻页序列的一部分，旧页起点历史立即作废。
  cancelPageScrollAnimation(scrollContainerRef.value)
  clearContinuousPageHistory(scrollContainerRef.value)
  lastContinuousPageTarget = null
  // Adjacent chapter already on screen: scroll to its top instead of
  // refetching and rebuilding the whole continuous list.
  suppressContinuousScrollSyncUntil = Date.now() + 500
  suppressContinuousAutoLoadUntil = Date.now() + 500
  previousAutoLoadArmed.value = false
  // 主动跳章落在章节开头, 不恢复上次位置
  markSkipPositionRestore(targetIndex)
  setContinuousActiveChapter(targetIndex, chapter.content, 0)
  // 当前章已在 DOM 里：先定位到章首。窗口裁剪由 currentIndex watcher 延迟
  // 调度，之后会按保留章节做滚动补偿，不会把视口拉回章尾。
  await nextTick()
  if (typeof window !== 'undefined') {
    await new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()))
  }
  scrollToContinuousChapter(targetIndex, false)
  return true
}

async function prevChapter() {
  const targetIndex = store.currentIndex - 1
  if (targetIndex < 0) {
    clearPendingPrevChapterLanding()
    return
  }

  if (!isContinuousMode.value) {
    // 跨章回退(在章首再往前翻)已经声明"要落在上一章末页"。这一条必须在 await
    // 之前取: 加载完成后索引清零的时机取决于 watcher 与微任务的先后, 事后再判断
    // 已经不可靠。
    const landingPending = isHorizontalPageMode.value
      && pendingPrevChapterLandingIndex === targetIndex
    // 跨章翻页是「进入目标章某一端」的明确意图: 向前落到新章首页, 向后由
    // applyPendingPrevChapterLanding 落到上一章末页。该章上次留下的阅读位置
    // 不属于这次进入, 必须挡在恢复之外 —— 否则位置恢复会把刚落好的页码拽走
    // (向后翻就会从末页跳到倒数第二页)。与目录跳转同一个标记、同一时机:
    // 在 await 之前置位, 因为索引变化触发的 watcher 可能早于本函数返回。
    markSkipPositionRestore(targetIndex)
    await store.prevChapter()
    if (landingPending) {
      // 落位改由 applyPendingPrevChapterLanding 在分页重建后兑现。这里**不能**走
      // scrollToTop —— 它把索引清 0, 而新章第 0 页是标题页, 于是"往前翻"停在标题页
      // (issue #7 的问题 2), 而且刚兑现的落位会被它当场覆盖。
      // 章节没切成功(书源报错)时意图作废, 免得之后落到无关章节的末页。
      if (store.currentIndex !== targetIndex) {
        clearPendingPrevChapterLanding()
      } else {
        await rebuildHorizontalPages()
        applyPendingPrevChapterLanding()
      }
      return
    }
    scrollToTop('instant')
    return
  }

  if (await jumpToRenderedContinuousChapter(targetIndex)) return
  await rebuildContinuousAtChapter(targetIndex)
}

async function nextChapter() {
  let targetIndex = store.currentIndex + 1
  if (targetIndex >= store.chapters.length) {
    // 已到目录末尾: 静默检查书源新章节(60 秒节流), 有更新则接着往下读
    const added = await store.refreshTocFromSource(TOC_END_CHECK_INTERVAL_MS)
    if (added <= 0) {
      appStore.showToast('已经是最新章节了', 'success')
      return
    }
    targetIndex = store.currentIndex + 1
    if (targetIndex >= store.chapters.length) return
  }

  if (!isContinuousMode.value) {
    // 与 prevChapter 同理: 跨章前进是「去新章开头」的明确意图, 目标章的历史
    // 位置不能参与这次恢复。置位必须在 await 之前(索引 watcher 可能先跑)。
    markSkipPositionRestore(targetIndex)
    await store.nextChapter()
    scrollToTop('instant')
    if (isHorizontalPageMode.value) await rebuildHorizontalPages()
    return
  }

  if (await jumpToRenderedContinuousChapter(targetIndex)) return
  await rebuildContinuousAtChapter(targetIndex)
}

async function jumpFromCatalog(targetIndex: number) {
  if (targetIndex < 0 || targetIndex >= store.chapters.length) return

  // 主动跳章是明确的"去这一章开头"意图, 与"跨章回退落末页"互斥: 残留的意图会在
  // 分页重建后被兑现, 把用户送到目标章的末页。
  clearPendingPrevChapterLanding()
  markSkipPositionRestore(targetIndex)
  pendingRestorePosition.value = null
  pendingRestoreAttempts = 0
  clearRestoreStabilizers()
  if (restorePositionTimer) {
    clearTimeout(restorePositionTimer)
    restorePositionTimer = null
  }
  if (persistPositionTimer) {
    clearTimeout(persistPositionTimer)
    persistPositionTimer = null
  }
  suppressPositionSaveUntil = Date.now() + 1200

  try {
    if (!isContinuousMode.value) {
      // 先关目录再加载：否则弹层一直遮着正文，用户看不到加载阶段提示
      store.closePanel()
      showControls.value = false
      await store.loadChapter(targetIndex)
      await nextTick()
      scrollToTop('instant')
    } else {
      // 连续模式同理：先关目录才能看到阶段提示
      store.closePanel()
      showControls.value = false
      await rebuildContinuousAtChapter(targetIndex)
      await nextTick()
    }
  } finally {
    if (skipPositionRestoreIndex === targetIndex) {
      skipPositionRestoreIndex = null
    }
    pendingRestorePosition.value = null
    pendingRestoreAttempts = 0
    clearRestoreStabilizers()
  }
  // 布局完成后重新定位章节标题。
  await revealChapterTitle(targetIndex)
}

async function rebuildContinuousAtChapter(targetIndex: number) {
  suppressContinuousScrollSyncUntil = Date.now() + 500
  suppressContinuousAutoLoadUntil = Date.now() + 500
  // 重建后落在目标章节开头, 不恢复上次位置
  cancelPageScrollAnimation(scrollContainerRef.value)
  clearContinuousPageHistory(scrollContainerRef.value)
  lastContinuousPageTarget = null
  markSkipPositionRestore(targetIndex)
  await initializeContinuousChapters(targetIndex, false, true)
}

/** 跳到章节顶部。'instant' 用于切章(必须瞬时, 否则新章内容会滚动着出现),
 *  默认的平滑分支走「动画时长」设置。 */
function scrollToTop(behavior: ScrollBehavior = 'smooth') {
  const container = scrollContainerRef.value
  if (!container) return
  if (isHorizontalPageMode.value) {
    // 分页模式的内容位移由 horizontalPageIndex 驱动(见 horizontalPageTransform),
    // 容器并不靠 scrollLeft 定位 —— 只调 scrollTo({left:0}) 视觉上会滑回首页,
    // 但索引没变, 再翻一页就会跳回原处, 进度与预加载判断也还是旧值。
    // 这里不做「已在首页就返回」的短路: 换章后分页是异步重建的, 此刻索引可能还是
    // 上一章的旧值, 短路会漏掉这次状态同步。
    horizontalPageIndex.value = 0
    syncHorizontalPageState()
    return
  }
  if (behavior === 'smooth') {
    updateReaderPageBottomClipAt(container, 0)
    animatePageScrollTo(container, 0, config.value.animateDuration, () => {
      updateReaderPageBottomClip(container)
    })
    return
  }
  container.scrollTo({ top: 0, behavior })
}

function scrollToBottom() {
  const container = scrollContainerRef.value
  if (!container) return
  if (isHorizontalPageMode.value) {
    // 尾页 = 末屏的起始栏(不是最后一栏): 多栏模式下索引必须落在屏边界上,
    // 否则会显示一个从半屏处开始的错位画面。
    horizontalPageIndex.value = horizontalLastPageStart.value
    syncHorizontalPageState()
    return
  }
  const target = Math.max(0, container.scrollHeight - container.clientHeight)
  updateReaderPageBottomClipAt(container, target)
  animatePageScrollTo(container, target, config.value.animateDuration, () => {
    updateReaderPageBottomClip(container)
  })
}

function getPositionStorageKey() {
  return store.book?.bookUrl ? `${READER_POSITION_PREFIX}${store.book.bookUrl}` : ''
}

/** 从打开书时的入口快照构造位置来源(书架/会话记录的进度)。
 *  不读活状态(durChapterPos/durChapterTime): 初始化滚动到章节顶部等过程
 *  会把它们清零, 用清零后的假数据会压过 localStorage 里的真实位置。 */
function buildServerSavedPosition(): SavedReadingPosition | null {
  const snapshot = store.openPosition
  if (!snapshot || snapshot.index !== store.currentIndex) return null
  const progress = snapshot.position > 1 ? snapshot.position / 10000 : snapshot.position
  return {
    chapterIndex: snapshot.index,
    progress: Math.max(0, Math.min(1, progress || 0)),
    // `durChapterTime` 是 Unix 秒, 本地快照是毫秒 —— 统一成毫秒, 免得
    // 任何基于时间戳的取舍把书架记录当成 1970 年的数据。
    updatedAt: toMillis(snapshot.time),
  }
}

function loadSavedReadingPosition() {
  // 远端位置已经完成精确恢复时，不能再用本地旧快照覆盖它；否则
  // 章节虽然正确，视口会又被恢复到章节开头。
  if (store.legadoPositionRestoreCompleted?.index === store.currentIndex) {
    pendingRestorePosition.value = null
    pendingRestoreAttempts = 0
    clearRestoreStabilizers()
    debugPositionLog('skip saved position after Legado restore', {
      currentIndex: store.currentIndex,
    })
    return
  }
  if (store.legadoPositionRestore?.index === store.currentIndex) {
    pendingRestorePosition.value = null
    pendingRestoreAttempts = 0
    clearRestoreStabilizers()
    debugPositionLog('skip saved position while restoring Legado position', {
      currentIndex: store.currentIndex,
    })
    return
  }
  if (pendingLegadoPageRestore.value?.index === store.currentIndex) {
    pendingRestorePosition.value = null
    pendingRestoreAttempts = 0
    clearRestoreStabilizers()
    return
  }
  if (shouldSkipPositionRestore(store.currentIndex)) {
    skipPositionRestoreIndex = null
    pendingRestorePosition.value = null
    pendingRestoreAttempts = 0
    clearRestoreStabilizers()
    debugPositionLog('skip saved position for chapter jump', {
      currentIndex: store.currentIndex,
    })
    return
  }
  const key = getPositionStorageKey()
  if (!key) {
    pendingRestorePosition.value = null
    pendingRestoreAttempts = 0
    debugPositionLog('skip load: no storage key')
    return
  }
  try {
    const raw = localStorage.getItem(key)
    const localSaved = raw ? JSON.parse(raw) as SavedReadingPosition : null
    const serverSaved = buildServerSavedPosition()

    let selected: SavedReadingPosition | null = null
    let source: 'local' | 'server' | 'none' = 'none'

    if (localSaved && localSaved.chapterIndex === store.currentIndex) {
      selected = localSaved
      source = 'local'
    }

    if (serverSaved && serverSaved.chapterIndex === store.currentIndex) {
      // 两个来源章号相同时**永远保留本地**: 本地是逐页写下的, 还带段落级锚点
      // (`paragraphIndex`), 恢复能精确到段; 书架那条由 10 秒自动保存与换章瞬间
      // 写入, 既粗糙又可能滞后。
      //
      // 早先这里用「进度差 ≥ 2%」决定要不要换成书架 —— 不看方向, 于是无论用户
      // 往后读还是往回读, 退出时那条更早的书架记录都会盖掉刚写下的位置:
      // 往后读会退回上一次的段落, 往回读会被拉回之前读得更远的地方。
      // 这里只在本地缺失时才会走到 server, 见下方 `if (!selected)`。
      if (!selected && shouldPreferServerReadingPosition(selected, serverSaved)) {
        selected = serverSaved
        source = 'server'
      }
    }

    if (!selected) {
      pendingRestorePosition.value = null
      pendingRestoreAttempts = 0
      clearRestoreStabilizers()
      debugPositionLog(raw ? 'ignored saved position' : 'no saved position', {
        key,
        currentIndex: store.currentIndex,
        localSaved,
        serverSaved,
      })
      return
    }

    pendingRestorePosition.value = selected
    pendingRestoreAttempts = 0
    clearRestoreStabilizers()
    debugPositionLog('loaded saved position', {
      key,
      saved: selected,
      source,
      localSaved,
      serverSaved,
      currentIndex: store.currentIndex,
      accepted: !!pendingRestorePosition.value,
    })
    if (pendingRestorePosition.value) {
      suppressPositionSaveUntil = Date.now() + 2500
    }
  } catch {
    pendingRestorePosition.value = null
    pendingRestoreAttempts = 0
    clearRestoreStabilizers()
    debugPositionLog('failed to parse saved position', { key })
  }
}

function saveReadingPosition(options: { force?: boolean } = {}) {
  // 位置保存必须拿最新进度：节流队列里可能还压着不足 100ms 的一次滚动值。
  flushScrollProgress()
  const key = getPositionStorageKey()
  const container = scrollContainerRef.value
  const suppressed = !options.force && Date.now() < suppressPositionSaveUntil
  // 退出阅读页时组件已经卸载、容器 ref 已置空, 但这次写入恰恰最要紧:
  // 它是「下次打开落在原处」的唯一保证。此时用 store 里最后已知的进度兜底,
  // 只是拿不到段落锚点(段落位置需要 DOM), 章节 + 进度比例已经足够恢复。
  if (options.force && key && !container && store.book && !store.loading) {
    const fallback: SavedReadingPosition = {
      chapterIndex: store.currentIndex,
      progress: Math.max(0, Math.min(1, store.chapterScrollProgress || 0)),
      updatedAt: Date.now(),
    }
    try {
      localStorage.setItem(key, JSON.stringify(fallback))
      debugPositionLog('saved position (force, no container)', { key, position: fallback })
    } catch {
      debugPositionLog('failed to save position (force, no container)', { key })
    }
    return
  }
  if (!key || !container || store.loading || !store.book || suppressed) {
    debugPositionLog('skip save', {
      key,
      hasContainer: !!container,
      loading: store.loading,
      hasBook: !!store.book,
      suppressed,
      currentIndex: store.currentIndex,
    })
    return
  }

  const basePosition: SavedReadingPosition = {
    chapterIndex: store.currentIndex,
    progress: store.chapterScrollProgress,
    updatedAt: Date.now(),
  }

  const anchorRatio = isContinuousMode.value ? CONTINUOUS_POSITION_ANCHOR_RATIO : 0.3
  const anchorViewportY = container.getBoundingClientRect().top + container.clientHeight * anchorRatio
  if (isContinuousMode.value && continuousChapters.value.length) {
    const section = container.querySelector(`.continuous-chapter[data-chapter-index="${store.currentIndex}"]`) as HTMLElement | null
    const paragraphs = Array.from(section?.querySelectorAll('.chapter-text p') || []) as HTMLElement[]
    if (paragraphs.length) {
      let activeParagraph = paragraphs[0]
      let paragraphIndex = 0
      paragraphs.forEach((paragraph, index) => {
        if (paragraph.getBoundingClientRect().top <= anchorViewportY) {
          activeParagraph = paragraph
          paragraphIndex = index
        }
      })
      const rect = activeParagraph.getBoundingClientRect()
      const paragraphProgress = rect.height > 0 ? Math.max(0, Math.min(1, (anchorViewportY - rect.top) / rect.height)) : 0
      basePosition.paragraphIndex = paragraphIndex
      basePosition.paragraphProgress = paragraphProgress
    }
  } else if (!isHorizontalPageMode.value) {
    const paragraphs = Array.from(chapterTextRef.value?.querySelectorAll('p') || []) as HTMLElement[]
    if (paragraphs.length) {
      let activeParagraph = paragraphs[0]
      let paragraphIndex = 0
      paragraphs.forEach((paragraph, index) => {
        if (paragraph.getBoundingClientRect().top <= anchorViewportY) {
          activeParagraph = paragraph
          paragraphIndex = index
        }
      })
      const rect = activeParagraph.getBoundingClientRect()
      const paragraphProgress = rect.height > 0 ? Math.max(0, Math.min(1, (anchorViewportY - rect.top) / rect.height)) : 0
      basePosition.paragraphIndex = paragraphIndex
      basePosition.paragraphProgress = paragraphProgress
    }
  }

  localStorage.setItem(key, JSON.stringify(basePosition))
  debugPositionLog('saved position', { key, position: basePosition })
}

function scheduleSaveReadingPosition() {
  if (persistPositionTimer) clearTimeout(persistPositionTimer)
  persistPositionTimer = window.setTimeout(() => {
    saveReadingPosition()
  }, 120)
}

function restoreReadingPosition() {
  const restored = restoreReadingPositionInternal(pendingRestorePosition.value, true)
  if (restored) settleInitialLanding()
  return restored
}

// 布局完成后立即恢复位置并显示正文。
function restoreInitialLandingAfterLayout() {
  if (pendingLegadoPageRestore.value || store.restoringLegadoProgress) {
    scheduleRestoreReadingPosition()
    return
  }
  if (!pendingRestorePosition.value) {
    settleInitialLanding()
    return
  }
  if (!restoreReadingPosition()) scheduleRestoreReadingPosition()
}

async function restoreLegadoReadingPosition() {
  const saved = pendingLegadoPageRestore.value
  const container = scrollContainerRef.value
  if (!saved || saved.index !== store.currentIndex || !store.legadoPositionRestore
    || !store.legadoPositionRestore.ready || store.loading || !container) return false

  const root = isContinuousMode.value
    ? container.querySelector(`.continuous-chapter[data-chapter-index="${saved.index}"] .chapter-text`)
    : chapterTextRef.value
  if (!root) return false
  const contentLength = root.textContent?.length || 0
  if (!contentLength) return false

  // 手机端的位置按清洗后的章节文本计算，网页端 DOM 会去掉标签和部分
  // 换行，两个长度不能直接等同。先映射到当前实际显示的文本长度。
  const sourceContentLength = Math.max(
    1,
    (store.content || '').replace(/<[^>]+>/g, '').length,
  )
  const domPosition = Math.max(0, Math.min(
    contentLength,
    Math.round(Math.max(0, saved.position) * contentLength / sourceContentLength),
  ))

  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  let remaining = domPosition
  let node: Text | null = null
  let offset = 0
  while (walker.nextNode()) {
    const candidate = walker.currentNode as Text
    const length = candidate.textContent?.length || 0
    if (length === 0) continue
    if (remaining <= length) {
      node = candidate
      offset = remaining
      break
    }
    remaining -= length
  }
  if (!node) {
    const fallbackWalker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    while (fallbackWalker.nextNode()) {
      const candidate = fallbackWalker.currentNode as Text
      if ((candidate.textContent?.length || 0) > 0) node = candidate
    }
    if (!node) return false
    offset = node.textContent?.length || 0
  }

  const range = document.createRange()
  const nodeLength = node.textContent?.length || 0
  const safeOffset = Math.max(0, Math.min(offset, nodeLength))
  // 折叠 Range 在部分 WebView 中没有尺寸，用一个字符范围可以稳定取得
  // 当前位置的行坐标；章节末尾则取最后一个字符。
  if (nodeLength > 0 && safeOffset >= nodeLength) {
    range.setStart(node, nodeLength - 1)
    range.setEnd(node, nodeLength)
  } else {
    range.setStart(node, safeOffset)
    range.setEnd(node, Math.min(nodeLength, safeOffset + 1))
  }
  const rect = range.getClientRects()[0] || range.getBoundingClientRect()
  const containerRect = container.getBoundingClientRect()
  const maxScroll = Math.max(0, container.scrollHeight - container.clientHeight)
  const rootRect = root.getBoundingClientRect()
  if (rootRect.height <= 0 || container.clientHeight <= 0) return false

  if (isHorizontalPageMode.value) {
    await rebuildHorizontalPages()
    const page = node.parentElement?.closest('.horizontal-page') as HTMLElement | null
    const pages = Array.from(container.querySelectorAll('.horizontal-page')) as HTMLElement[]
    const pageIndex = page ? pages.indexOf(page) : -1
    if (pageIndex < 0 || !pages.length) return false
    // 一屏恰好一页: 目标页索引直接就是它在页面列表里的下标。
    horizontalPageIndex.value = clampReaderPageIndex(pageIndex, pages.length)
    pendingLegadoPageRestore.value = null
    legadoPositionRestoreAttempts = 0
    legadoPositionRestoreSettling = false
    if (legadoPositionRestoreTimer) {
      clearTimeout(legadoPositionRestoreTimer)
      legadoPositionRestoreTimer = null
    }
    pendingRestorePosition.value = null
    pendingRestoreAttempts = 0
    clearRestoreStabilizers()
    suppressPositionSaveUntil = Date.now() + 700
    store.setChapterScrollProgress(saved.progress)
    store.clearLegadoPositionRestore(saved.token)
    settleInitialLanding()
    debugPositionLog('restored Legado horizontal position', { saved, pageIndex })
    return true
  }

  // 手机端保存的是章节内字符偏移。网页端排版可能不同，因此字符范围
  // 用于精确定位，范围坐标不可用时按当前正文长度换算比例。
  // store 在目标章节正文加载完成时已经用同一份正文计算过一次进度。
  // 优先使用这个结果，避免 DOM 清洗差异让字符偏移重新映射到错误位置。
  const renderedProgress = Math.max(0, Math.min(1,
    saved.progress > 0 ? saved.progress : domPosition / contentLength,
  ))
  const ratioTargetTop = maxScroll * renderedProgress
  const hasRangeRect = Boolean(rect.height || rect.width)
  const rangeTargetTop = hasRangeRect
    ? container.scrollTop + rect.top - containerRect.top - container.clientHeight * 0.12
    : ratioTargetTop
  // 比例位置是稳定结果，字符范围只在与比例位置接近时做精细校正。
  // 某些 WebView 的 Range 坐标会错误地返回章节顶部，不能直接采用。
  const rangeTolerance = Math.max(container.clientHeight * 1.5, maxScroll * 0.12)
  let targetTop = Math.abs(rangeTargetTop - ratioTargetTop) <= rangeTolerance
    ? rangeTargetTop
    : ratioTargetTop
  if (isContinuousMode.value) {
    const section = root.closest('.continuous-chapter') as HTMLElement | null
    if (!section) return false
    const nextSection = section.nextElementSibling as HTMLElement | null
    const sectionHeight = Math.max(
      1,
      (nextSection ? nextSection.offsetTop : container.scrollHeight) - section.offsetTop,
    )
    const sectionRatioTarget = Math.max(
      section.offsetTop,
      section.offsetTop + sectionHeight * renderedProgress - container.clientHeight * 0.12,
    )
    const sectionRangeTolerance = Math.max(container.clientHeight * 1.5, sectionHeight * 0.12)
    if (!hasRangeRect || Math.abs(rangeTargetTop - sectionRatioTarget) > sectionRangeTolerance) {
      targetTop = sectionRatioTarget
    }
  } else if (!hasRangeRect || (renderedProgress > 0.02 && rangeTargetTop < maxScroll * 0.05)) {
    targetTop = ratioTargetTop
  }
  if (renderedProgress > 0.02 && maxScroll > 4 && targetTop < maxScroll * 0.05) {
    targetTop = ratioTargetTop
  }
  targetTop = Math.max(0, Math.min(maxScroll, targetTop))
  // 远端位置不在章节开头时，长章节必须已经产生可滚动高度。
  // 页面尚未完成布局时先等待，不能把 scrollTop=0 当成恢复成功。
  if (renderedProgress > 0.02 && maxScroll <= 4 && contentLength > container.clientHeight / 2) {
    return false
  }
  suppressContinuousScrollSyncUntil = Date.now() + 700
  suppressPositionSaveUntil = Date.now() + 700
  const previousScrollBehavior = container.style.scrollBehavior
  container.style.scrollBehavior = 'auto'
  container.scrollTop = targetTop
  if (Math.abs(container.scrollTop - targetTop) > 2) {
    container.scrollTo({ top: targetTop, behavior: 'auto' })
  }
  container.style.scrollBehavior = previousScrollBehavior
  legadoPositionRestoreTargetTop = targetTop
  legadoPositionRestoreTargetMaxScroll = maxScroll
  legadoPositionRestoreSettling = true
  store.setChapterScrollProgress(renderedProgress)
  // 正文转换、高亮和排版可能在滚动后再次改变 DOM 高度。延迟确认，
  // 避免位置刚恢复就被后续更新弹回章节开头。
  window.requestAnimationFrame(() => {
    window.requestAnimationFrame(() => {
      window.setTimeout(() => {
        legadoPositionRestoreSettling = false
        if (store.legadoPositionRestore?.token !== saved.token) return
        const currentMaxScroll = Math.max(0, container.scrollHeight - container.clientHeight)
        const layoutStillChanging = Math.abs(currentMaxScroll - legadoPositionRestoreTargetMaxScroll) > 24
        if (Math.abs(container.scrollTop - legadoPositionRestoreTargetTop) > 12 || layoutStillChanging) {
          legadoPositionRestoreSettling = false
          scheduleLegadoPositionRestore()
          return
        }
        pendingLegadoPageRestore.value = null
        legadoPositionRestoreAttempts = 0
        if (legadoPositionRestoreTimer) {
          clearTimeout(legadoPositionRestoreTimer)
          legadoPositionRestoreTimer = null
        }
        pendingRestorePosition.value = null
        pendingRestoreAttempts = 0
        clearRestoreStabilizers()
        store.clearLegadoPositionRestore(saved.token)
        saveReadingPosition({ force: true })
        settleInitialLanding()
      }, 80)
    })
  })
  debugPositionLog('restored Legado character position', { saved, targetTop })
  return true
}

function scheduleLegadoPositionRestore() {
  if (legadoPositionRestoreSettling) return
  if (legadoPositionRestoreTimer) return
  void nextTick().then(async () => {
    if (await restoreLegadoReadingPosition()) return
    if (!pendingLegadoPageRestore.value) {
      settleInitialLanding()
      return
    }
    if (legadoPositionRestoreAttempts >= 100 && !store.loading) {
      settleInitialLanding()
      return
    }
    legadoPositionRestoreAttempts += 1
    legadoPositionRestoreTimer = window.setTimeout(() => {
      legadoPositionRestoreTimer = null
      scheduleLegadoPositionRestore()
    }, 80)
  })
}

function clearRestoreStabilizers() {
  while (restoreStabilizeTimers.length) {
    const timer = restoreStabilizeTimers.pop()
    if (typeof timer === 'number') clearTimeout(timer)
  }
}

function scheduleRestoreStabilization(saved: SavedReadingPosition) {
  clearRestoreStabilizers()
  if (!isIosWebkit.value || isHorizontalPageMode.value) return
  ;[140, 320, 680].forEach((delay) => {
    const timer = window.setTimeout(() => {
      if (store.loading || !scrollContainerRef.value || saved.chapterIndex !== store.currentIndex) return
      void nextTick(() => {
        restoreReadingPositionInternal(saved, false)
      })
    }, delay)
    restoreStabilizeTimers.push(timer)
  })
}

function restoreReadingPositionInternal(saved: SavedReadingPosition | null, finalize: boolean) {
  const container = scrollContainerRef.value
  if (!saved || !container || saved.chapterIndex !== store.currentIndex) {
    debugPositionLog('restore aborted', {
      hasSaved: !!saved,
      hasContainer: !!container,
      savedChapterIndex: saved?.chapterIndex,
      currentIndex: store.currentIndex,
    })
    return false
  }

  if (isHorizontalPageMode.value) {
    // 左右分页的画面位置**只由 `horizontalPageIndex` 的 transform 驱动**,
    // 滚动容器是 overflow: hidden、没有可滚动空间(见 .horizontal-page-mode
    // 与 horizontalPageTransform)。所以这里绝不能像纵向/连续模式那样按
    // `scrollLeft` 定位: 那个轴上 maxScroll 恒为 0, scrollTo 是空操作 ——
    // 恢复"成功"了却停在第一页, 正是「重进回到章节开头」的根因。
    //
    // 位置必须落回页索引。`syncHorizontalPageState` 保存的进度就是
    // `horizontalPageIndex / 末页索引`, 这里按同一个公式反向映射即可,
    // 与窗口缩放、改排版后的比例映射(readerPageIndexFromProgress)同源。
    if (store.loading || !horizontalPages.value.length) {
      debugPositionLog('restore waiting: horizontal content not ready', {
        saved,
        loading: store.loading,
        pages: horizontalPages.value.length,
      })
      return false
    }
    // 分页还是上一章的产物时, 页数是旧章的, 按它算索引会落错页。
    // 等 rebuildHorizontalPages 用新章正文重建完再恢复。
    if (isHorizontalPagesStale()) {
      debugPositionLog('restore waiting: horizontal pages are stale', {
        saved,
        pages: horizontalPages.value.length,
      })
      return false
    }
    const pageIndex = readerPageIndexFromProgress(
      Math.max(0, Math.min(1, saved.progress || 0)),
      horizontalPages.value.length,
    )
    horizontalPageIndex.value = pageIndex
    // 索引与容器的 scrollLeft 无关, 但仍归零: 旧实现留下的非零 scrollLeft
    // 会被 handleScroll 当成翻页信号。
    if (container.scrollLeft !== 0) {
      container.scrollTo({ left: 0, behavior: 'auto' })
    }
    if (finalize) {
      pendingRestorePosition.value = null
      pendingRestoreAttempts = 0
      // 恢复本身会改变索引, 这里同步一次让本章进度与页索引对齐; 期间禁止
      // 保存, 否则 handleScroll 会拿恢复中途的索引覆盖掉刚读到位置。
      suppressPositionSaveUntil = Date.now() + 400
      syncHorizontalPageState()
    }
    debugPositionLog('restored horizontal position', { saved, pageIndex })
    return true
  }

  const anchorOffset = container.clientHeight * (isContinuousMode.value ? CONTINUOUS_POSITION_ANCHOR_RATIO : 0.3)
  let targetTop = 0

  if (isContinuousMode.value) {
    if (store.loading || !continuousChapters.value.length) {
      debugPositionLog('restore waiting: continuous content not ready', {
        saved,
        loading: store.loading,
        continuousCount: continuousChapters.value.length,
      })
      return false
    }
    const section = container.querySelector(`.continuous-chapter[data-chapter-index="${saved.chapterIndex}"]`) as HTMLElement | null
    if (!section) {
      debugPositionLog('restore failed: section not found', {
        saved,
        availableSections: Array.from(container.querySelectorAll('.continuous-chapter')).map((el) => (el as HTMLElement).dataset.chapterIndex),
      })
      return false
    }
    const paragraphs = Array.from(section.querySelectorAll('.chapter-text p')) as HTMLElement[]
    if (typeof saved.paragraphIndex === 'number' && !paragraphs.length) {
      debugPositionLog('restore waiting: continuous paragraphs not ready', {
        saved,
        sectionIndex: saved.chapterIndex,
      })
      return false
    }
    if (paragraphs.length && typeof saved.paragraphIndex === 'number') {
      const paragraph = paragraphs[Math.max(0, Math.min(paragraphs.length - 1, saved.paragraphIndex))]
      const top = paragraph.getBoundingClientRect().top - container.getBoundingClientRect().top + container.scrollTop
      const paragraphProgress = Math.max(0, Math.min(1, saved.paragraphProgress || 0))
      targetTop = Math.max(section.offsetTop, top + paragraph.offsetHeight * paragraphProgress - anchorOffset)
    } else {
      const nextSection = section.nextElementSibling as HTMLElement | null
      const sectionHeight = Math.max(1, (nextSection ? nextSection.offsetTop : container.scrollHeight) - section.offsetTop)
      if ((saved.progress || 0) > 0 && sectionHeight <= Math.max(1, container.clientHeight * 0.25)) {
        debugPositionLog('restore waiting: continuous section height not ready', {
          saved,
          sectionHeight,
          clientHeight: container.clientHeight,
        })
        return false
      }
      targetTop = Math.max(
        section.offsetTop,
        section.offsetTop + sectionHeight * Math.max(0, Math.min(1, saved.progress || 0)),
      )
    }
  } else {
    const paragraphs = Array.from(chapterTextRef.value?.querySelectorAll('p') || []) as HTMLElement[]
    if (store.loading || !chapterTextRef.value) {
      debugPositionLog('restore waiting: chapter content not ready', {
        saved,
        loading: store.loading,
        hasChapterText: !!chapterTextRef.value,
      })
      return false
    }
    if (typeof saved.paragraphIndex === 'number' && !paragraphs.length) {
      debugPositionLog('restore waiting: chapter paragraphs not ready', {
        saved,
      })
      return false
    }
    if (paragraphs.length && typeof saved.paragraphIndex === 'number') {
      const paragraph = paragraphs[Math.max(0, Math.min(paragraphs.length - 1, saved.paragraphIndex))]
      const top = paragraph.getBoundingClientRect().top - container.getBoundingClientRect().top + container.scrollTop
      const paragraphProgress = Math.max(0, Math.min(1, saved.paragraphProgress || 0))
      targetTop = top + paragraph.offsetHeight * paragraphProgress - anchorOffset
    } else {
      const maxScroll = Math.max(0, container.scrollHeight - container.clientHeight)
      if ((saved.progress || 0) > 0 && maxScroll <= 4) {
        debugPositionLog('restore waiting: max scroll not ready', {
          saved,
          scrollHeight: container.scrollHeight,
          clientHeight: container.clientHeight,
          maxScroll,
        })
        return false
      }
      targetTop = maxScroll * Math.max(0, Math.min(1, saved.progress || 0))
    }
  }

  // Position restore must never animate — 'auto' would follow the
  // container's CSS scroll-behavior: smooth and visibly roll the page.
  container.scrollTo({ top: Math.max(0, targetTop), behavior: 'instant' })
  if (finalize) {
    pendingRestorePosition.value = null
    pendingRestoreAttempts = 0
    const suppressMs = isContinuousMode.value && isIosWebkit.value ? 1600 : 500
    suppressContinuousScrollSyncUntil = Date.now() + suppressMs
    suppressContinuousAutoLoadUntil = Date.now() + suppressMs
    scheduleRestoreStabilization(saved)
  }
  suppressPositionSaveUntil = Date.now() + 400
  // 刚恢复到的位置页底可能又压到半行；这里立刻按新位置重算裁剪，
  // 否则首屏/切章后会先露出半行，翻一次页才被裁掉，看起来像"回去少一行"。
  updateReaderPageBottomClip(container)
  debugPositionLog('restored vertical position', {
    saved,
    targetTop,
    isContinuous: isContinuousMode.value,
    finalize,
  })
  return true
}

function scheduleRestoreReadingPosition() {
  if (pendingLegadoPageRestore.value) {
    scheduleLegadoPositionRestore()
    return
  }
  if (store.restoringLegadoProgress) {
    debugPositionLog('defer restore: Legado progress is restoring', {
      currentIndex: store.currentIndex,
    })
    return
  }
  if (restorePositionTimer) clearTimeout(restorePositionTimer)
  if (legadoPositionRestoreTimer) clearTimeout(legadoPositionRestoreTimer)
  debugPositionLog('schedule restore', {
    attempts: pendingRestoreAttempts,
    hasPending: !!pendingRestorePosition.value,
    currentIndex: store.currentIndex,
  })
  restorePositionTimer = window.setTimeout(() => {
    void nextTick(() => {
      const restored = restoreReadingPosition()
      if (!restored && pendingRestorePosition.value
        && (pendingRestoreAttempts < 12 || store.loading)) {
        if (pendingRestoreAttempts < 12) pendingRestoreAttempts += 1
        debugPositionLog('restore retry', {
          attempts: pendingRestoreAttempts,
          pending: pendingRestorePosition.value,
          currentIndex: store.currentIndex,
        })
        scheduleRestoreReadingPosition()
      } else {
        if (!restored) {
          debugPositionLog('restore gave up', {
            attempts: pendingRestoreAttempts,
            pending: pendingRestorePosition.value,
            currentIndex: store.currentIndex,
          })
          pendingRestorePosition.value = null
          pendingRestoreAttempts = 0
        }
        settleInitialLanding()
      }
    })
  }, pendingRestoreAttempts === 0 ? 0 : 80)
}

const {
  clearReadingClass,
  startAutoScroll,
  stopAutoScroll,
  pauseAutoScrollForManualInput,
  startSpeech,
  speechPrev,
  speechNext,
  restartSpeechFromCurrentParagraph,
  cancelSpeechTransition,
  cancelPendingChapterFollow,
  markChapterChangeFromScroll,
  markManualReadingInput,
  disposeAutoPlayback,
} = useReaderAutoPlayback(
  store,
  computed(() => ({
    clickAction: config.value.clickAction,
    autoScrollSpeed: config.value.autoScrollSpeed,
  })),
  isContinuousMode,
  scrollContainerRef,
  chapterTextRef,
  nextChapter,
  prevChapter,
  isHorizontalPageMode,
  horizontalPageIndex,
  {
    isReady: () => isHorizontalPageMode.value
      && !store.loading
      && !isHorizontalPagesStale()
      && horizontalPages.value.length > 0,
    isLastPage: () => horizontalPageIndex.value >= horizontalLastPageStart.value,
    turnNext: () => {
      // 防御过期分页: 章节刚切换、新页还没建好时推进旧页数组会污染新章进度。
      if (!isHorizontalPageMode.value || store.loading || isHorizontalPagesStale()) return
      beginHorizontalPageTurnGuard()
      clearSelectionBeforePageTurn()
      horizontalPageIndex.value = Math.min(
        horizontalLastPageStart.value,
        horizontalPageIndex.value + 1,
      )
      scrollContainerRef.value?.scrollTo({ left: 0, behavior: 'auto' })
      syncHorizontalPageState()
      clearSelectionAfterPageTurn((Number(config.value.animateDuration) || 0) + 80)
    },
  },
)

/** 手动输入(滚轮/触摸/点击/按键)时中断翻页补间并暂停自动滚动。
 *  补间每帧直接写 scrollTop, 不中断会与用户自己的滚动互相抢位置。 */
function handleManualReadingInput() {
  cancelPageScrollAnimation(scrollContainerRef.value)
  pauseAutoScrollForManualInput()
  // 让朗读的「自滚保护窗口」知道这是用户在滚：此后反推出的索引变化按用户跳章处理。
  markManualReadingInput()
}

function clearReaderPageBottomClip(cancelAnimation = false) {
  readerPageClipToken += 1
  cancelScheduledReaderPageBottomClip()
  // 只有排版/正文真的重建时才作废在途补间：连续阅读跨章时 store.currentIndex
  // 会随滚动变化，但 DOM 和视口都没变，补间必须继续跑完，否则每次跨章只挪
  // 一小段，表现为卡在两章之间。
  if (cancelAnimation) {
    cancelPageScrollAnimation(scrollContainerRef.value)
    // 跳章/排版变了，旧页起点历史也不再可信。
    clearContinuousPageHistory(scrollContainerRef.value)
    lastContinuousPageTarget = null
  }
  applyReaderPageBottomClip(scrollContainerRef.value, 0)
}

/** 页底裁剪高度写到滚动容器上；0 表示当前页底正好落在行边界。
 *
 *  用**内联 clip-path** 而不是常驻的 CSS 变量：值为 0 时直接不写，容器就是
 *  普通的合成滚动层；只有页底真的压到半行时才加一条矩形裁剪。CSS 变量方案
 *  会让容器常驻一个 clip 节点，滚动时整块内容都要过一遍裁剪。
 *  内联样式也不受 Vue 的 class 补丁影响（`:class` 变化时不会把它冲掉）。 */
function applyReaderPageBottomClip(container: HTMLElement | null | undefined, value: number) {
  if (!container) return
  const next = value > 0.5
    ? `inset(0 0 ${Math.round(value * 10) / 10}px 0)`
    : ''
  // 逐帧调用时值常常连续几帧不变（正好落在行边界），别重复写样式。
  if (container.style.clipPath === next) return
  container.style.clipPath = next
}

/** 计算正文区上下留白，使可视正文高度成为行高的整数倍。
 *
 *  为什么需要：视口高度通常不是行高的整数倍，页顶对齐行首时页底必然余一小截，
 *  反之亦然。把余量平均分到上下，页顶页底就能同时落在整行边界，不再需要遮罩。
 */
function updateReaderLineInset() {
  const container = scrollContainerRef.value
  const lineHeight = config.value.fontSize * config.value.lineHeight
  if (!container || !Number.isFinite(lineHeight) || lineHeight <= 0) {
    readerLineInset.value = 0
    return
  }
  const height = container.clientHeight
  if (height <= 0) {
    readerLineInset.value = 0
    return
  }
  const usable = Math.floor(height / lineHeight) * lineHeight
  readerLineInset.value = Math.max(0, (height - usable) / 2)
}

/** 按真实行盒算出页底被切断的半行高度，写进遮罩。 */
function updateReaderPageBottomClip(container: HTMLElement | null | undefined) {
  if (!container) return
  if (isHorizontalPageMode.value) {
    applyReaderPageBottomClip(container, 0)
    return
  }
  applyReaderPageBottomClip(container, getReaderPageBottomClip(container))
}

/** 按指定滚动位置算出页底裁剪值。
 *
 *  翻页补间在启动前用它按**目标位置**预置裁剪框：补间期间裁剪值保持不变，
 *  容器不再逐帧重绘（见 utils/readerPaging 的 getReaderPageBottomClipAt），
 *  落页时正好是这次翻页该有的最终值。 */
function updateReaderPageBottomClipAt(
  container: HTMLElement | null | undefined,
  scrollTop: number,
) {
  if (!container) return
  if (isHorizontalPageMode.value) {
    applyReaderPageBottomClip(container, 0)
    return
  }
  applyReaderPageBottomClip(container, getReaderPageBottomClipAt(container, scrollTop))
}

/** 自由滚动时把页底裁剪更新跟到每一帧。
 *
 *  这里**必须**逐帧更新：只在停手后补算的话，停手那一瞬间页底半行会被一次性
 *  裁掉，看起来就是"闪一下消失"，产品上不可接受。代价是每帧一次整屏重绘，
 *  所以同一条 scroll 热路径上不能再叠别的每帧开销（进度写回已改成 100ms 合并，
 *  见 queueScrollProgress；章节列表已做缓存）。 */
let readerPageClipRaf: number | null = null

function cancelScheduledReaderPageBottomClip() {
  if (readerPageClipRaf === null) return
  cancelAnimationFrame(readerPageClipRaf)
  readerPageClipRaf = null
}

function scheduleReaderPageBottomClipUpdate() {
  if (readerPageClipRaf !== null) return
  // 翻页补间自己按目标位置预置裁剪，帧内不用再跟。
  if (isPageScrollAnimating(scrollContainerRef.value)) return
  readerPageClipRaf = requestAnimationFrame(() => {
    readerPageClipRaf = null
    const container = scrollContainerRef.value
    if (!container || isPageScrollAnimating(container)) return
    updateReaderPageBottomClip(container)
  })
}

/** 连续阅读里当前位置是否仍属于同一次翻页序列：补间还在跑，或刚落在本命令的
 *  目标上（浏览器会把 scrollTop 取整）。是的话页起点历史继续有效；手动滚动、
 *  自动阅读、跳章后位置已经脱离，历史作废，向上翻改走行盒反推。 */
function shouldKeepContinuousPageHistory(container: HTMLElement | null | undefined): boolean {
  if (!isContinuousMode.value || !container) return false
  if (isPageScrollAnimating(container)) return true
  return lastContinuousPageTarget !== null
    && Math.abs(container.scrollTop - lastContinuousPageTarget) <= 2
}

/** 纵向整页翻页：目标位置来自真实行盒，不再按字号推算。 */
function scrollPageToDirection(
  container: HTMLElement,
  direction: 'forward' | 'backward',
) {
  const token = ++readerPageClipToken
  // 快速连按时补间还在途中，不能拿 current scrollTop（那是动画中间值，会把按键
  // 吞掉或落回上一页）。animatePageScrollTo 会记录本次补间的最终页起点，直接用它；
  // 补间结束/被取消后它自动失效，此时 scrollTop 就是用户真实停留的位置
  // （手动滚动、自动阅读、朗读跳段都会 cancel 这个补间）。
  const fromScrollTop = getPageScrollAnimationTarget(container) ?? container.scrollTop
  // 连续阅读是多章拼成的长流，页高不固定：按真实行盒取"页底第一条没完整
  // 显示的行"，把它的整行留给下一页；开启「保留上一页末行」时下一页页顶
  // 退到上一条完整行，重复最后一行。分页阅读仍走整章页起点序列，两者都用
  // fromScrollTop（而不是 container.scrollTop）：补间途中连按时，后者是动画
  // 中间值，会把按键吞掉或落回上一页。
  const target = isContinuousMode.value
    ? findContinuousPageTarget(container, direction, fromScrollTop, config.value.keepPreviousPageLastLine)
    : findReaderPageTargetFrom(container, fromScrollTop, direction, config.value.keepPreviousPageLastLine)
  if (target === null) {
    // 已到本章最后一页/第一页。旧页起点历史跨到新章后不再可信。
    if (isContinuousMode.value) {
      clearContinuousPageHistory(container)
      lastContinuousPageTarget = null
    }
    // 先把仍在途的补间走完再跨章，否则换章时容器停在半路，位置恢复会把用户放回错误的一页。
    const activeTarget = getPageScrollAnimationTarget(container)
    if (activeTarget !== null) {
      // 补间仍在跑：保持原终点，等它结束再跨章。
      animatePageScrollTo(container, activeTarget, config.value.animateDuration, () => {
        if (token !== readerPageClipToken) return
        if (direction === 'forward') void nextChapter()
        else void prevChapter()
      }, undefined, true)
      return
    }
    if (direction === 'forward') void nextChapter()
    else void prevChapter()
    return
  }
  if (isContinuousMode.value) {
    // 记录本次命令的最终页顶；下一次向上翻优先从这里精确回退。
    lastContinuousPageTarget = target
  } else {
    lastContinuousPageTarget = null
  }
  // 按**目标页底**预置裁剪值：补间期间不再逐帧改 clip-path（那会让整屏
  // 正文每帧重绘一遍），落页时这个值正好等于最终位置应有的裁剪高度。
  updateReaderPageBottomClipAt(container, target)
  animatePageScrollTo(container, target, config.value.animateDuration, () => {
    if (token !== readerPageClipToken) return
    updateReaderPageBottomClip(container)
  }, undefined, true)
}

// Click behavior
function handleBackgroundClick(e: Event) {
  // If clicked directly on the reader-view wrapper, toggle controls
  if ((e.target as HTMLElement).classList.contains('reader-view')) {
    collapseControlsByClick()
  }
}

function handleContextMenu(event: MouseEvent) {
  event.preventDefault()
  const text = window.getSelection?.()?.toString().trim() || ''
  const width = 190
  // 菜单项数按实际会渲染的数量算, 别再用固定 342 —— 多了「加入书架」这一项后
  // 固定值会让贴底的菜单溢出窗口, 最后几项点不到。
  // 36px/项 + 上下 padding, 与 .reader-context-menu 的样式保持一致。
  const itemCount = 6
    + (text ? 2 : 0)                       // 搜索选中内容 / 替换
    + (canAddToShelf.value ? 1 : 0)        // 加入书架
    + (isLocalBook(store.book) || appStore.isWebMode ? 0 : 1) // 换源
  const height = itemCount * 36 + 16
  readerContextMenu.value = {
    visible: true,
    top: Math.min(event.clientY, Math.max(8, window.innerHeight - height - 8)),
    left: Math.min(event.clientX, Math.max(8, window.innerWidth - width - 8)),
    text,
  }
}

async function prevChapterFromContextMenu() {
  closeReaderContextMenu()
  await prevChapter()
}

async function nextChapterFromContextMenu() {
  closeReaderContextMenu()
  await nextChapter()
}

function closeReaderContextMenu() {
  readerContextMenu.value.visible = false
}

function searchContextSelection() {
  const text = readerContextMenu.value.text
  closeReaderContextMenu()
  if (text) {
    searchQuery.value = text.slice(0, 80)
    openSearch()
  }
}

function replaceContextSelection() {
  const text = readerContextMenu.value.text
  closeReaderContextMenu()
  if (text) {
    replaceDialog.value = {
      visible: true,
      pattern: text,
      replacement: '',
      scope: 'book',
      isRegex: false,
      saving: false,
    }
  }
}

function closeReplaceDialog() {
  if (replaceDialog.value.saving) return
  replaceDialog.value.visible = false
}

async function saveReplaceDialog() {
  const pattern = replaceDialog.value.pattern.trim()
  if (!pattern || replaceDialog.value.saving) return
  replaceDialog.value.saving = true
  const saved = await addSelectionReplaceRule(replaceDialog.value.scope, pattern, {
    replacement: replaceDialog.value.replacement,
    isRegex: replaceDialog.value.isRegex,
  })
  replaceDialog.value.saving = false
  if (saved) {
    replaceDialog.value.visible = false
    if (isContinuousMode.value) {
      syncContinuousChapterHtml()
    } else if (isHorizontalPageMode.value) {
      await rebuildHorizontalPages()
    } else {
      await nextTick()
    }
  }
}

async function bookmarkContextSelection() {
  const text = readerContextMenu.value.text
  closeReaderContextMenu()
  if (text) {
    await addSelectionBookmark(text)
    return
  }
  try {
    await store.addBookmark()
    appStore.showToast('已添加当前页书签', 'success')
  } catch {
    appStore.showToast('加入书签失败', 'error')
  }
}

function openCatalogFromContextMenu() {
  closeReaderContextMenu()
  store.openPanel('catalog')
}

function openSourceFromContextMenu() {
  closeReaderContextMenu()
  store.openPanel('source')
}

/** 打开书失败后的「重试」：重新走一遍 loadBook（会重取详情与目录）。
 *
 *  必须在用户点击时重来，而不是自动重试 —— 失败原因常常是书源站点临时
 *  不可达或需要登录，自动循环重试只会把站点打成限流。 */
async function retryOpenBook() {
  const current = store.book
  if (!current) {
    exitReader()
    return
  }
  try {
    await store.loadBook(current, false)
  } catch (error) {
    appStore.showToast((error as Error).message || '重试失败', 'error')
  }
}

function openSourcePanelFromError() {
  store.openPanel('source')
}

function toggleAutoReadingFromContextMenu() {
  closeReaderContextMenu()
  store.toggleAutoReading()
  appStore.showToast(store.isAutoScrolling ? '已开始自动翻页' : '已停止自动翻页', 'success')
}

function stopAutoReadingFromStatus() {
  store.stopAutoReading()
  appStore.showToast('已停止自动翻页', 'success')
}

async function refreshFromContextMenu() {
  closeReaderContextMenu()
  const localTxt = isLocalTxtBook(store.book)
  try {
    if (localTxt) {
      if (await store.refreshChapters()) {
        appStore.showToast('本地 TXT 目录和当前章节已刷新', 'success')
      }
    } else {
      await store.refreshContent()
      appStore.showToast('当前章节已刷新', 'success')
    }
  } catch (error) {
    if (!localTxt) appStore.showToast((error as Error).message || '刷新失败', 'error')
  }
}

function handleGlobalClick(e: MouseEvent) {
  if (store.activePanel) return
  closeReaderContextMenu()
  if (suppressNextReaderClick.value) {
    suppressNextReaderClick.value = false
    return
  }
  if (Date.now() < suppressNextTapUntil) return
  if (Date.now() < suppressSelectionCloseUntil.value) return
  if (selectionMenu.value.visible) {
    hideSelectionMenu()
    return
  }
  if (window.getSelection?.()?.toString().trim()) return

  const target = e.target as HTMLElement | null
  if (isReaderInteractiveClickTarget(target)) return
  if (showControls.value && !store.activePanel) {
    collapseControlsByClick()
    return
  }
  if (store.isAutoScrolling) return
  
  // 自定义九宫格优先：每格的动作由用户配置，命中后直接分派，不再走下面的
  // 「上/下三分区」老逻辑。两套九宫格按当前阅读模式各取各的 —— 左右翻页与
  // 上下滚动的分区方向相反，不能共用一张网格。
  const profile = activeClickAreaProfile.value
  if (config.value.clickAreaModes[profile] === 'custom') {
    const zone = clickAreaZoneAt(
      e.clientX / window.innerWidth,
      e.clientY / window.innerHeight,
    )
    runClickAreaAction(config.value.clickAreaProfiles[profile][zone])
    return
  }

  // 左右分页模式: 全平台按横向分区(左 30% 上一页, 右 30% 下一页),
  // 竖向分区只适用于滚动模式。
  if (isHorizontalPageMode.value) {
    const x = e.clientX / window.innerWidth
    if (x < 0.3) {
      clickZoneAction('prev')
    } else if (x > 0.7) {
      clickZoneAction('next')
    } else {
      clickZoneAction('menu')
    }
  } else {
    const y = e.clientY / window.innerHeight
    if (y < 0.3) {
      clickZoneAction('prev')
    } else if (y > 0.7) {
      clickZoneAction('next')
    } else {
      clickZoneAction('menu')
    }
  }
}

/**
 * 九宫格动作分派。
 *
 * 与手机端 `ReadView.click(action)` 的 action 表对应（菜单/上一页/下一页/上一章/
 * 下一章/书签/目录/搜索/听书/无操作）。这里刻意**复用**已有函数，不重写一套翻页
 * 逻辑：`pageForward` 自己会处理左右分页、章节边界与自动滚动中断，直接调它即可。
 */
function runClickAreaAction(action: ClickAreaAction) {
  switch (action) {
    case 'menu':
      if (showControls.value) collapseControlsByClick()
      else showControls.value = true
      return
    case 'prevPage':
      // 自动滚动中点击翻页区: 先中断补间并暂停自动滚动，静止后自动恢复
      // (与老三分区的 clickZoneAction 走同一个入口)。
      handleManualReadingInput()
      pageBackward()
      return
    case 'nextPage':
      handleManualReadingInput()
      pageForward()
      return
    case 'prevChapter':
      handleManualReadingInput()
      void prevChapter()
      return
    case 'nextChapter':
      handleManualReadingInput()
      void nextChapter()
      return
    case 'bookmark':
      void store.addBookmark()
        .then(() => appStore.showToast('已添加当前页书签', 'success'))
        .catch(() => appStore.showToast('加入书签失败', 'error'))
      return
    case 'catalog':
      store.openPanel('catalog')
      return
    case 'search':
      openSearch()
      return
    case 'tts':
      handleTTS()
      return
    case 'none':
    default:
      return
  }
}

function clickZoneAction(zone: 'prev' | 'menu' | 'next') {
  if (zone === 'menu') {
    // 宽屏也走"点击正文中部呼出控件": 阅读页控件已统一为 ReaderMobileControls,
    // 不再有"鼠标移到边缘滑出竖栏"这条宽屏专属路径, 这里不能再按 isMobile 拦截,
    // 否则大窗口下点了中部什么都不会发生。
    // 悬停模式下指针常常还贴着边缘, 收起要一并静默, 否则会立刻被悬停弹回来。
    if (showControls.value) collapseControlsByClick()
    else showControls.value = true
    return
  }

  if (config.value.clickAction === 'none') return

  const container = scrollContainerRef.value
  if (!container) return

  // 自动滚动时点击翻页区: 先中断补间并暂停自动滚动, 静止后自动恢复。
  handleManualReadingInput()

  if (isHorizontalPageMode.value) {
    if (zone === 'next') pageForward()
    else pageBackward()
    return
  }

  const h = container.clientHeight

  if (config.value.clickAction === 'next') {
    pageForward()
    return
  }
  
  if (zone === 'next') {
    if (container.scrollTop + h >= container.scrollHeight - 10) {
      if (config.value.clickAction === 'auto') nextChapter()
    } else {
      scrollPageToDirection(container, 'forward')
    }
  } else {
    if (container.scrollTop === 0) {
      if (config.value.clickAction === 'auto') prevChapter()
    } else {
      scrollPageToDirection(container, 'backward')
    }
  }
}

/** 滚动进度的写回节流。
 *
 *  scroll 事件一秒能来上百次，而 `store.setChapterScrollProgress` 不只是写
 *  一个数字：它会同步跟书架记录、序列化轻量进度写 localStorage，还会让
 *  进度条组件重渲染。滚动时按 100ms 合并一次，滚动停止后由尾定时器补上
 *  最后一次 —— 进度条与「关闭后仍停在原处」都不受影响。 */
const SCROLL_PROGRESS_INTERVAL_MS = 100
let pendingScrollProgress: number | null = null
let scrollProgressTimer: number | null = null
let lastScrollProgressAt = 0

function flushScrollProgress() {
  if (pendingScrollProgress === null) return
  const value = pendingScrollProgress
  pendingScrollProgress = null
  lastScrollProgressAt = performance.now()
  store.setChapterScrollProgress(value)
}

function resetScrollProgressQueue() {
  if (scrollProgressTimer !== null) {
    window.clearTimeout(scrollProgressTimer)
    scrollProgressTimer = null
  }
  pendingScrollProgress = null
}

function queueScrollProgress(progress: number) {
  pendingScrollProgress = progress
  const elapsed = performance.now() - lastScrollProgressAt
  if (elapsed >= SCROLL_PROGRESS_INTERVAL_MS) {
    if (scrollProgressTimer !== null) {
      window.clearTimeout(scrollProgressTimer)
      scrollProgressTimer = null
    }
    flushScrollProgress()
    return
  }
  if (scrollProgressTimer === null) {
    scrollProgressTimer = window.setTimeout(() => {
      scrollProgressTimer = null
      flushScrollProgress()
    }, SCROLL_PROGRESS_INTERVAL_MS - elapsed)
  }
}

function handleScroll() {
  hideSelectionMenu()
  const container = scrollContainerRef.value
  // 滚动时页底裁剪跟到每一帧，免得停手瞬间半行"闪一下消失"。
  if (container) scheduleReaderPageBottomClipUpdate()
  // 连续阅读里，只有「翻页补间还在跑」或「刚落在上一次翻页的目标上」才保留
  // 页起点历史；手动滚轮、自动阅读、跳章后的滚动都要把历史清掉，否则向上
  // 翻会回到一个早已离开的页顶。
  if (container && isContinuousMode.value && !shouldKeepContinuousPageHistory(container)) {
    clearContinuousPageHistory(container)
    lastContinuousPageTarget = null
  }
  if (container && isContinuousMode.value && continuousChapters.value.length) {
    if (Date.now() < suppressContinuousScrollSyncUntil) {
      scheduleSaveReadingPosition()
      return
    }
    // 原地刷新期间索引与进度都不变, 重排造成的滚动事件不能反推当前章 ——
    // 刷新瞬间 offsetTop 尚未稳定, 反推会把上一章判成当前章并改写 currentIndex。
    if (store.refreshing) {
      scheduleSaveReadingPosition()
      return
    }
    const sections = getContinuousSections()
    if (sections.length) {
      const anchorLine = container.scrollTop + container.clientHeight * CONTINUOUS_POSITION_ANCHOR_RATIO
      let activeSection = sections[0]
      for (const section of sections) {
        if (section.offsetTop <= anchorLine) {
          activeSection = section
        } else {
          break
        }
      }

      const activeIndex = Number(activeSection.dataset.chapterIndex || 0)
      const activeChapter = getContinuousChapter(activeIndex)
      const firstIndex = Number(sections[0].dataset.chapterIndex || 0)
      if (activeIndex === firstIndex && container.scrollTop > 12) {
        armPreviousAutoLoad()
      }
      const nextSection = sections[sections.indexOf(activeSection) + 1] || null
      const sectionRange = Math.max(
        1,
        (nextSection ? nextSection.offsetTop : container.scrollHeight) - activeSection.offsetTop,
      )
      const progress = Math.max(0, Math.min(1, (container.scrollTop - activeSection.offsetTop) / sectionRange))
      if (activeChapter) {
        if (store.currentIndex !== activeIndex || store.content !== activeChapter.content) {
          // 自然滚动进入新章节: 视口本身就是正确的阅读位置, 跳过位置恢复。
          // 否则短章节下(进度接近 1)恢复会与滚动/裁剪补偿拉扯, 把视口拽到章节尾部。
          // 仅在索引变化时标记 —— 内容差异但索引相同的分支不触发 currentIndex
          // watcher, 标记无人消费会成为残留。
          if (store.currentIndex !== activeIndex) {
            markSkipPositionRestore(activeIndex)
            // 告诉朗读：这次索引变化是滚动反推出来的（可能是 TTS 自己的自动滚动，
            // 也可能是用户滚动 —— 由上手输入时刻区分，见 isSpeechSelfScroll）。
            markChapterChangeFromScroll()
          }
          setContinuousActiveChapter(activeIndex, activeChapter.content, progress)
        } else {
          queueScrollProgress(progress)
        }

      }
    }

    if (Date.now() >= suppressContinuousAutoLoadUntil) {
      if (previousAutoLoadArmed.value && container.scrollTop <= 12) {
        loadContinuousPrev()
      }
      const continuousRemaining = container.scrollHeight - (container.scrollTop + container.clientHeight)
      // 提前两屏就把下一章拉进缓存: 只按"距底不足 480px"触发时, 用户往往已经
      // 滚到列表末尾, 那时再取正文就只能显示「正在加载下一章…」。
      if (config.value.enablePreload && continuousRemaining < container.clientHeight * 2) {
        preloadContinuousAhead()
      }
      if (continuousRemaining < 480) {
        loadContinuousNext()
      }
    }
  } else if (container) {
    const maxScroll = Math.max(1, container.scrollHeight - container.clientHeight)
    const progress = isHorizontalPageMode.value
      ? (() => {
          const maxPage = Math.max(0, horizontalPages.value.length - 1)
          return maxPage <= 0 ? 1 : horizontalPageIndex.value / maxPage
        })()
      : (container.scrollHeight <= container.clientHeight ? 1 : container.scrollTop / maxScroll)
    queueScrollProgress(progress)
    if (isHorizontalPageMode.value) {
      updateHorizontalMetrics()
      horizontalPageIndex.value = clampReaderPageIndex(
        horizontalPageIndex.value,
        horizontalPages.value.length,
      )
      if (container.scrollLeft !== 0) {
        container.scrollTo({ left: 0, behavior: 'auto' })
      }
      if (shouldPreloadNextChapter()) {
        store.preloadAroundChapter(store.currentIndex)
      }
    } else if (config.value.enablePreload && container.scrollHeight - (container.scrollTop + container.clientHeight) < container.clientHeight * 1.5) {
      store.preloadAroundChapter(store.currentIndex)
    }
  }
  // 滚动时按原行为收起控件。悬停模式下只在指针停在菜单栏上(顶栏滚轮翻页)时才留 ——
  // 热区里的正文不算, 否则鼠标停在边缘看正文时菜单栏会一直常驻遮挡。
  if (showControls.value && !store.activePanel && !hoverPointerOnControls) {
    showControls.value = false
  }
  scheduleSaveReadingPosition()
  serverProgressAutoSaveScheduler.schedule()
}

function handleTouchStart(event: TouchEvent) {
  handleManualReadingInput()
  hideSelectionMenu()
  const touch = event.touches[0]
  if (!touch) return
  touchState.value = {
    startX: touch.clientX,
    startY: touch.clientY,
    startAt: Date.now(),
    moving: true,
    horizontalLocked: false,
  }
}

function handleTouchMove(event: TouchEvent) {
  if (!isMobile.value || config.value.readMethod !== '左右翻页' || !touchState.value.moving) return
  const selectedText = window.getSelection?.()?.toString().trim()
  if (selectedText) return
  // Keep long-press text selection gestures available on mobile.
  if (Date.now() - touchState.value.startAt > 220) return
  const touch = event.touches[0]
  if (!touch) return
  const deltaX = touch.clientX - touchState.value.startX
  const deltaY = touch.clientY - touchState.value.startY
  if (Math.abs(deltaX) > 12 && Math.abs(deltaX) > Math.abs(deltaY)) {
    touchState.value.horizontalLocked = true
    event.preventDefault()
  }
}

function handleTouchEnd(event: TouchEvent) {
  if (!isMobile.value || config.value.readMethod !== '左右翻页' || !touchState.value.moving) {
    touchState.value.moving = false
    return
  }
  const target = event.target as HTMLElement | null
  if (isReaderInteractiveClickTarget(target)) {
    touchState.value.moving = false
    return
  }
  const touchDuration = Date.now() - touchState.value.startAt
  const selectedText = window.getSelection?.()?.toString().trim()
  if (selectedText) {
    suppressNextTapUntil = Date.now() + 900
    touchState.value.moving = false
    scheduleSelectionMenuUpdate(260)
    return
  }
  const touch = event.changedTouches[0]
  if (!touch) {
    touchState.value.moving = false
    return
  }
  const deltaX = touch.clientX - touchState.value.startX
  const deltaY = touch.clientY - touchState.value.startY
  let didPageTurn = false
  if (Math.abs(deltaX) > 18 && Math.abs(deltaX) > Math.abs(deltaY)) {
    suppressNextTapUntil = Date.now() + 350
    if (deltaX < 0) {
      pageForward()
    } else {
      pageBackward()
    }
    didPageTurn = true
  }
  touchState.value.moving = false
  if (!didPageTurn && touchDuration > 260) {
    // Long-press should be reserved for native text selection, not page action.
    suppressNextTapUntil = Date.now() + 900
    scheduleSelectionMenuUpdate(260)
    return
  }
  if (!didPageTurn) {
    const moved = Math.hypot(deltaX, deltaY)
    if (touchDuration <= 260 && moved < 10) {
      suppressNextTapUntil = Date.now() + 350
      if (showControls.value && !store.activePanel) {
        collapseControlsByClick()
      } else if (config.value.clickAreaModes[activeClickAreaProfile.value] === 'custom') {
        const zone = clickAreaZoneAt(
          touch.clientX / window.innerWidth,
          touch.clientY / window.innerHeight,
        )
        runClickAreaAction(config.value.clickAreaProfiles[activeClickAreaProfile.value][zone])
      } else {
        const x = touch.clientX / window.innerWidth
        if (x < 0.3) {
          clickZoneAction('prev')
        } else if (x > 0.7) {
          clickZoneAction('next')
        } else {
          clickZoneAction('menu')
        }
      }
    } else {
      window.setTimeout(() => {
        alignHorizontalToNearestPage(touchState.value.moving)
      }, 120)
    }
  }
  scheduleSelectionMenuUpdate(260)
}

function openCachePanel() {
  store.togglePanel('cache')
}

// Keyboard shortcuts
/** 当前阅读模式大类: 左右分页 vs 上下滚动(含连续阅读)。 */
const readingModeKind = computed<'paged' | 'scroll'>(() => (
  isHorizontalPageMode.value ? 'paged' : 'scroll'
))

/* ─── 全屏 ───
 *  实现在 composables/useAppFullscreen：全屏是窗口级状态，必须独立于路由存在
 *  （在书架页按 F11 也要能退出，见 issue #33 补充反馈）。这里只保留阅读页
 *  特有的收尾动作 —— 切换后重新对齐阅读位置。 */

/** 全屏切换后布局会重排：让阅读位置的恢复重新对齐。
 *  Tauri 的全屏事件也会触发 window resize，视口尺寸的同步由 composable 负责。 */
function afterFullscreenToggle() {
  window.requestAnimationFrame(() => {
    scheduleRestoreReadingPosition()
  })
}

function toggleFullscreen() {
  void toggleAppFullscreen()
    .then(afterFullscreenToggle)
    .catch((error) => {
      // 全屏失败时用户按 F11 毫无反应也没有任何提示，只能反复按。
      // 至少给一条 toast，并清除期望值以免后续取反错乱。
      resetFullscreenIntent()
      appStore.showToast((error as Error)?.message || '切换全屏失败', 'warning')
    })
}

/** 「返回」: 按弹层 → 选区菜单 → 搜索 → 朗读面板 → 书详情的顺序逐层退出,
 *  都没有时回到进入阅读页前的页面(书海/书架/最近…)。
 *
 *  **工具栏不参与这一串层级**(判定见 utils/readerBack, 已单测覆盖)。旧实现把
 *  "收起工具栏"排在"退出"之前, 于是用户按第一次 Esc 只是把菜单栏收起来、
 *  第二次才回书架 —— 也就是 issue #19 的「第一次会先隐藏顶层菜单栏」。工具栏
 *  本来就会随滚动/点击正文/指针离开自己收起, 不需要靠「返回」来关。 */
function handleReaderBack() {
  switch (resolveReaderBackTarget({
    panelOpen: !!store.activePanel,
    selectionMenuVisible: selectionMenu.value.visible,
    searchOpen: showSearch.value,
    ttsOpen: showTTSPanel.value,
    bookInfoOpen: showBookInfo.value,
    clickAreaOpen: showClickAreaSettings.value,
  })) {
    case 'clickArea':
      showClickAreaSettings.value = false
      return
    case 'panel':
      store.closePanel()
      return
    case 'selectionMenu':
      hideSelectionMenu()
      return
    case 'search':
      closeSearch()
      return
    case 'tts':
      closeTTSPanel()
      return
    case 'bookInfo':
      showBookInfo.value = false
      return
    default:
      exitReader()
  }
}

/** 执行快捷键动作。返回 true 表示已处理(调用方据此决定是否 preventDefault)。
 *
 *  不依赖滚动容器的动作先处理: 章节加载的短暂窗口内容器为空, 「返回」这类
 *  动作必须仍然可用(旧实现里 Esc / F11 / Ctrl+F 也都位于容器检查之前)。 */
function runHotkeyAction(action: HotkeyActionId): boolean {
  switch (action) {
    case 'none':
      return false
    case 'back':
      handleReaderBack()
      return true
    case 'fullscreen':
      toggleFullscreen()
      return true
    case 'nightMode':
      store.toggleNight()
      return true
    case 'catalog':
      store.togglePanel('catalog')
      return true
    case 'settings':
      store.togglePanel('settings')
      return true
    case 'search':
      openSearch()
      return true
    case 'autoScroll':
      store.isAutoScrolling = !store.isAutoScrolling
      return true
    case 'speech':
      if (store.isSpeaking) store.stopTTS()
      else startSpeech()
      return true
    default:
      break
  }

  // 以下动作都需要滚动容器。
  const container = scrollContainerRef.value
  if (!container) return false

  switch (action) {
    case 'prevPage':
      pageBackward()
      return true
    case 'nextPage':
      pageForward()
      return true
    case 'prevChapter':
      void prevChapter()
      return true
    case 'nextChapter':
      void nextChapter()
      return true
    case 'chapterStart':
      scrollToTop()
      return true
    case 'chapterEnd':
      scrollToBottom()
      return true
    default:
      return false
  }
}

/** 键盘/鼠标共用的快捷键派发。返回 true 表示已处理(调用方据此 preventDefault)。
 *
 *  抽出这一层的直接原因: 鼠标键与滚轮也要走完全相同的「模式分流 → 弹层拦截 →
 *  返回优先」规则, 任何一条在两处各写一遍都迟早走偏。 */
function dispatchHotkey(keyId: string | null): boolean {
  if (!keyId) return false
  // 设置面板正在录入快捷键: 这次按键/滚轮属于录入, 不能执行任何功能。
  // 见 readerHotkeys 的「录入态」说明 —— 面板开关类动作在弹层打开时是放行的,
  // 不做这层拦截会把设置面板自己切走。
  if (isHotkeyCaptureActive()) return false
  const action = resolveHotkeyAction(store.hotkeyBindings, keyId, readingModeKind.value)
  if (!action) return false

  // 「返回」优先于弹层拦截: 否则 Esc 在弹层打开时会被下面的 return 吃掉。
  if (action === 'back') {
    return runHotkeyAction(action)
  }

  // 全屏/搜索是界面级动作, 面板开关是 toggle 语义 —— 弹层打开时都要放行,
  // 否则「打开目录」的键无法再关掉目录。其余按键在弹层打开时不生效, 避免误触翻页。
  if (store.activePanel) {
    if (isActionAllowedWhilePanelOpen(action)) return runHotkeyAction(action)
    return false
  }

  // 自动滚动期间的导航按键先暂停, 静止后自动恢复。翻页键不能在这里 cancel：
  // 连续按方向键时，上一次补间应继续跑，新的翻页命令从它的目标页起点接着排。
  if (action === 'chapterStart' || action === 'chapterEnd') {
    handleManualReadingInput()
  } else if (action === 'prevPage' || action === 'nextPage') {
    pauseAutoScrollForManualInput()
    markManualReadingInput()
  }

  return runHotkeyAction(action)
}

/** 键盘: 焦点在输入类控件里时不当作快捷键(用户正在打字)。
 *  与旧实现保持一致 —— 只看 input/textarea/select/可编辑区, 不含 button:
 *  工具栏按钮获得焦点后按方向键仍应翻页。 */
function isKeyboardHotkeyBlocked(): boolean {
  const activeElement = document.activeElement as HTMLElement | null
  const tagName = activeElement?.tagName?.toLowerCase()
  return tagName === 'input' || tagName === 'textarea' || tagName === 'select'
    || Boolean(activeElement?.isContentEditable)
}

/** 鼠标/滚轮: 事件落在可交互控件上时不当作快捷键(实现见 utils/readerHotkeys)。
 *
 *  中键/侧键用的是 isMouseButtonHotkeyBlocked —— 规则与滚轮不同, 原因见那里的说明。 */

function handleKeydown(e: KeyboardEvent) {
  const keyId = hotkeyIdFromEvent(e)
  // 用户自定义绑定的 F10 组合键优先；裸 Alt/F10 没有绑定动作时才阻止系统菜单。
  if (shouldPreventSystemMenuKey(e) && (!keyId || !store.hotkeyBindings[keyId]?.length)) {
    e.preventDefault()
    return
  }
  if (!keyId) return
  // 「返回」不受输入框限制。搜索面板一打开就把焦点放进输入框, 若连 Esc 也拦掉,
  // 用户在搜索框里按 Esc 会毫无反应(面板关不掉, 也退不出阅读页), 只能先用鼠标
  // 点一下正文。返回是"离开当前层"的通用语义, 与正在打字不冲突: 它不往输入框
  // 里插入字符, 也不改变光标位置。
  const action = resolveHotkeyAction(store.hotkeyBindings, keyId, readingModeKind.value)
  if (action !== 'back' && isKeyboardHotkeyBlocked()) return

  // 矩阵里没有换绑的按键不拦截: 用户在设置里把某键设为「不操作」后,
  // 该键应彻底交还浏览器, 而不是被静默吞掉。
  if (dispatchHotkey(keyId)) e.preventDefault()
}

/** 该鼠标键在当前模式下是否有**可执行**的快捷键动作(仅解析, 不执行)。
 *
 *  判定逻辑在 utils/readerHotkeys 的 mouseButtonHotkeyAction —— 抽到那里是为了
 *  能被单测直接锁住, 而不是让测试复刻一份同样的代码(改了实现测试也不失败)。 */
function mouseButtonHotkeyAction(e: MouseEvent): HotkeyActionId | null {
  return resolveMouseButtonHotkeyAction(store.hotkeyBindings, e, readingModeKind.value)
}

/** 鼠标键(中键/侧键)触发快捷键。
 *
 *  左右键不参与(见 utils/readerHotkeys 的说明): 它们是点击翻页与右键菜单的
 *  载体。中键/侧键在浏览器里还有默认行为 —— 中键自动滚动在 mousedown 起步,
 *  侧键前进/后退在松开时触发 —— 因此命中的按键要在 mousedown、mouseup、
 *  auxclick 三处一致地拦掉。 */
function handleReaderMouseDown(e: MouseEvent) {
  if (isMouseButtonHotkeyBlocked(e.target)) return
  if (!mouseButtonHotkeyAction(e)) return

  // 鼠标键已绑定到一个真实动作 → 这一次按下归应用所有。
  //
  // 为什么不能只按 dispatchHotkey 的返回值来决定是否拦截:
  //  弹层打开时翻页类动作会被**合法地拒绝**(返回 false), 但按键的默认行为
  //  (侧键导航)仍必须拦掉, 否则对着目录按侧键会把整个页面导航走。
  //
  // 为什么必须 stopPropagation(用户反馈「侧键已录入但按了没反应」的根因):
  //  事件先到 window 捕获阶段的这里, 执行 nextPage → 启动 rAF 翻页补间;
  //  若不停止传播, 它会继续冒泡到滚动容器上的 @mousedown=
  //  handleManualReadingInput, 后者调用 cancelPageScrollAnimation ——
  //  补间每帧才写 scrollTop, 被取消后位置一帧都没动, 表现就是「按了没反应」。
  //  键盘翻页不经过 @mousedown, 所以只有鼠标键会失灵。
  //  实测: 不停止传播时补间被取消(位置 0 → 0), 停止后补间跑完 62 帧(0 → 200)。
  e.preventDefault()
  e.stopPropagation()
  dispatchHotkey(hotkeyIdFromMouseEvent(e))
}

/** 中键点击链接会在新标签打开(auxclick 默认行为), 命中绑定时一并拦掉。 */
function handleReaderAuxClick(e: MouseEvent) {
  if (isMouseButtonHotkeyBlocked(e.target)) return
  if (!mouseButtonHotkeyAction(e)) return
  e.preventDefault()
}

/** 侧键的前进/后退导航在松开时触发(Chromium 行为, 见 MDN 与 three.js
 *  issue #15713), 只拦 mousedown 不够。
 *
 *  用捕获阶段: 要抢在 document 冒泡阶段的选区菜单监听之前, 且中键/侧键的松开
 *  本就不该被当成一次文本选择。 */
function handleReaderMouseUpForHotkey(e: MouseEvent) {
  if (isMouseButtonHotkeyBlocked(e.target)) return
  if (!mouseButtonHotkeyAction(e)) return
  e.preventDefault()
  e.stopPropagation()
}

// Toolbar actions
async function toggleBookmark() {
  store.togglePanel('bookmark')
}

function handleTTS() {
  ttsPanelDismissed.value = false
  showTTSPanel.value = true
}

/** 关闭听书面板 = 结束听书。否则面板消失后朗读还在继续, 而用户已经没有任何
 *  入口回到它(除非再点一次听书), 容易变成"关不掉的声音"。 */
function closeTTSPanel() {
  showTTSPanel.value = false
  ttsPanelDismissed.value = true
  cancelPendingChapterFollow()
  cancelSpeechTransition()
  store.stopTTS()
}

function toggleSpeechFromPanel() {
  ttsPanelDismissed.value = false
  showTTSPanel.value = true
  if (store.isPaused) {
    cancelSpeechTransition()
    store.pauseTTS()
    return
  }
  if (!store.isSpeaking) {
    startSpeech()
    return
  }
  cancelSpeechTransition()
  store.pauseTTS()
}

function handleStopTTS() {
  cancelPendingChapterFollow()
  cancelSpeechTransition()
  store.stopTTS()
}

watch(() => store.isAutoScrolling, (val) => {
  store.autoReading = val
  if (val) {
    // 自动阅读与翻页补间都写 scrollTop。常规翻页会先中断补间, 但工具栏的
    // 「自动阅读」按钮在滚动容器之外, 不经过手动输入拦截, 这里补一次。
    cancelPageScrollAnimation(scrollContainerRef.value)
    startAutoScroll()
  } else {
    stopAutoScroll()
  }
})

watch(showTTSPanel, (visible) => {
  if (!visible) return
})

/** 面板显隐/形态变化都会改变它占的高度, 量完必须重新分页:
 *  分页按容器高度切页, 容器没变高就还是旧页边界, 底部照样被遮。
 *  监听渲染形态而不是偏好值: 进出迷你模式时形态会被覆盖成气泡,
 *  只看 ttsPanelState 会漏掉这次变化, 高度与分页都停在旧值。 */
watch([showTTSPanel, ttsPanelDisplayState], async () => {
  await nextTick()
  measureTtsPanelInset()
  await nextTick()
  if (isHorizontalPageMode.value) {
    await rebuildHorizontalPages()
  }
})

function changeVoice(name: string) {
  store.setVoiceName(name)
  ttsPanelDismissed.value = false
  showTTSPanel.value = true
  if (store.isSpeaking && !store.isPaused) {
    restartSpeechFromCurrentParagraph()
  }
}

function changeOpenAIVoice(voiceId: string) {
  store.setOpenAISpeechVoice(voiceId)
  ttsPanelDismissed.value = false
  showTTSPanel.value = true
  if (store.isSpeaking && !store.isPaused) {
    restartSpeechFromCurrentParagraph()
  }
}

function adjustSpeechRate(delta: number) {
  const next = Math.max(0.5, Math.min(3, parseFloat((store.speechConfig.speechRate + delta).toFixed(1))))
  store.setSpeechRate(next)
  ttsPanelDismissed.value = false
  showTTSPanel.value = true
  if (store.isSpeaking && !store.isPaused) {
    restartSpeechFromCurrentParagraph()
  }
}

function adjustSpeechPitch(delta: number) {
  const next = Math.max(0.5, Math.min(2, parseFloat((store.speechConfig.speechPitch + delta).toFixed(1))))
  store.setSpeechPitch(next)
  ttsPanelDismissed.value = false
  showTTSPanel.value = true
  if (store.isSpeaking && !store.isPaused) {
    restartSpeechFromCurrentParagraph()
  }
}

function setSpeechTimer(minutes: number) {
  store.setSpeechStopTimer(minutes)
  ttsPanelDismissed.value = false
  showTTSPanel.value = true
}
async function openInfo() {
  if (!store.book) return
  showBookInfo.value = true
  bookInfoBook.value = {
    ...store.book,
    durChapterIndex: store.currentIndex,
    durChapterTitle: store.currentChapter?.title || store.book.durChapterTitle,
  }
  try {
    const latest = await getBookInfo(store.book.bookUrl, store.book.origin)
    bookInfoBook.value = {
      ...store.book,
      ...latest,
      durChapterIndex: store.currentIndex,
      durChapterTitle: store.currentChapter?.title || latest.durChapterTitle || store.book.durChapterTitle,
    }
  } catch {
    appStore.showToast('获取书籍详情失败，已显示当前缓存信息', 'warning')
  }
}

/** 把当前阅读的书加入书架（issue #28 第 1 点）。
 *
 *  只提交书籍标识 + 阅读进度：`save_book` 在「本书已在书架」时会走覆盖分支，
 *  所以这个动作只允许在**确定未上架**时触发（见 `canAddToShelf`）；万一用户
 *  抢先加了（另一个窗口/另一台设备），提交的字段也都是这本书自己的真实值，
 *  不会清掉别人的自定义封面或简介。
 */
async function addCurrentBookToShelf() {
  const book = store.book
  if (!book || addingToShelf.value) return
  if (!canAddToShelf.value) {
    closeReaderContextMenu()
    return
  }
  // 先关菜单再等网络: 菜单浮在正文上, 留着它挡住「已加入书架」的提示。
  closeReaderContextMenu()
  addingToShelf.value = true
  try {
    const latest = await getBookInfo(book.bookUrl, book.origin).catch(() => null)
    const merged: Book = latest ? { ...book, ...latest } : { ...book }
    await shelfStore.addBook({
      ...merged,
      // 用当前阅读位置作为初始进度，而不是书里可能过期的 durChapter*。
      durChapterIndex: store.currentIndex,
      durChapterTitle: store.currentChapter?.title || merged.durChapterTitle,
      durChapterTime: Date.now(),
    })
    appStore.showToast(`已将《${book.name}》加入书架`, 'success')
  } catch (error) {
    appStore.showToast((error as Error).message || '加入书架失败', 'error')
  } finally {
    addingToShelf.value = false
  }
}

/** 离开阅读页: 同步写出本地位置, 后台再补服务端/WebDAV 两份。
 *
 *  这里**不能** await 进度写入 —— 那是 issue #19「有时候几秒才退出、有时候
 *  秒出」的根因: 写入耗时取决于后端/网盘, 守卫一挡就成了退出耗时的一部分。
 *  本地位置在 captureProgressForSync + savePosition 里同步落盘, 已经足够保证
 *  「下次打开落在原处」; 远程两份由 exitSaver 在后台跑完。 */
onBeforeRouteLeave(() => {
  captureProgressForSync()
  void readerProgressExitSaver.flushBeforeRouteLeave()
  return true
})

/** 等目录加载完再恢复位置/绑事件。
 *
 *  超时兜底是必需的: 详情页点章节现在是「先跳转、后加载」, 阅读页挂载时目录往往
 *  还在拉取。若书源请求长挂不返回, 没有超时就会一直卡在这里, 后面的滚轮监听、
 *  TTS 计时器、事件注册全都不执行 —— 页面停在半初始化状态。到点后先按现有状态
 *  继续初始化, 目录回来后 store 的响应式仍会驱动正文渲染。 */
const CHAPTER_LIST_WAIT_TIMEOUT_MS = 5000

async function waitForChapterListReady() {
  if (!store.chaptersLoading) return
  await new Promise<void>((resolve) => {
    let settled = false
    const finish = () => {
      if (settled) return
      settled = true
      stop()
      clearTimeout(timer)
      resolve()
    }
    const stop = watch(() => store.chaptersLoading, (loading) => {
      if (!loading) finish()
    }, { flush: 'sync' })
    const timer = setTimeout(finish, CHAPTER_LIST_WAIT_TIMEOUT_MS)
  })
}

let horizontalWheelLockUntil = 0
let horizontalWheelChapterTurnPending = false
/** 滚轮快捷键的节流: 一次物理滚动会产生一串 wheel 事件, 不节流会连续翻很多页。 */
let wheelHotkeyLockUntil = 0

async function finishHorizontalWheelChapterTurn() {
  try {
    await nextTick()
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
  } finally {
    horizontalWheelLockUntil = Date.now() + 80
    horizontalWheelChapterTurnPending = false
  }
}

function handleReaderWheel(event: WheelEvent) {
  if (isPointerHotkeyBlocked(event.target)) return

  // 滚轮快捷键优先于内置滚轮行为(分页模式翻页 / Ctrl+滚轮改字号):
  //  用户在设置里把滚轮绑成某个动作, 就该执行那个动作, 否则这个绑定永远
  //  抢不过内置行为、形同虚设。Ctrl+滚轮已被字号缩放占用, 这里让路。
  //
  //  刻意跳过弹层打开的情形: 面板里滚轮必须归面板自己滚动(目录/设置都是长
  //  列表)。键盘在弹层打开时仍放行目录/设置/搜索/全屏, 滚轮没跟这条规则对齐
  //  —— 代价是把滚轮绑到「目录」后不能用滚轮关掉自己打开的面板, 但换来的是
  //  面板内滚动始终可用, 这个取舍更划算。
  //
  //  只有在动作**真的执行了**才拦: 绑到「不操作」、或需要滚动容器而容器尚未
  //  就绪时 dispatchHotkey 返回 false, 此时必须放行给下面的内置滚动 —— 否则
  //  滚轮既没触发动作、又被 preventDefault 吞掉, 页面就再也滚不动了。
  if (!store.activePanel) {
    const wheelKeyId = hotkeyIdFromWheelEvent(event)
    if (wheelKeyId && store.hotkeyBindings[wheelKeyId]?.length) {
      const now = Date.now()
      // 节流窗口内: 这次滚轮同属一串连续事件, 一并拦掉以免漏给内置行为。
      if (now < wheelHotkeyLockUntil) {
        event.preventDefault()
        return
      }
      if (dispatchHotkey(wheelKeyId)) {
        wheelHotkeyLockUntil = now + 180
        event.preventDefault()
        return
      }
    }
  }

  if (store.activePanel) return

  // 左右分页模式: 滚轮/触控板横向滑动手势直接翻页。
  // 不受「点击翻页: 禁用」影响, 避免禁用后除键盘外无法翻页。
  if (isHorizontalPageMode.value && !event.ctrlKey) {
    event.preventDefault()
    const now = Date.now()
    if (now < horizontalWheelLockUntil || horizontalWheelChapterTurnPending) return
    if (event.deltaY > 0 || event.deltaX > 0) {
      horizontalWheelLockUntil = now + 180
      const leavingChapter = horizontalPageIndex.value >= horizontalLastPageStart.value
      if (leavingChapter) horizontalWheelChapterTurnPending = true
      const turn = pageForward()
      if (leavingChapter) {
        void turn.then(
          () => finishHorizontalWheelChapterTurn(),
          (error) => {
            console.warn('[reader] EPUB chapter turn failed', error)
            return finishHorizontalWheelChapterTurn()
          },
        )
      }
    } else if (event.deltaY < 0 || event.deltaX < 0) {
      horizontalWheelLockUntil = now + 180
      const leavingChapter = horizontalPageIndex.value <= 0
      if (leavingChapter) horizontalWheelChapterTurnPending = true
      const turn = pageBackward()
      if (leavingChapter) {
        void turn.then(
          () => finishHorizontalWheelChapterTurn(),
          (error) => {
            console.warn('[reader] EPUB chapter turn failed', error)
            return finishHorizontalWheelChapterTurn()
          },
        )
      }
    }
    return
  }

  handleReaderFontSizeWheel(
    config.value.fontSize,
    event,
    (fontSize) => store.updateConfig('fontSize', fontSize),
  )
}

onMounted(async () => {
  // 替换规则与初始化并行，书签在后台加载。
  const replaceRulesReady = store.fetchReplaceRules({ force: false })
  // 快捷键不能等目录与网盘进度同步：慢网盘时 Esc / 返回键会一起失效。
  window.addEventListener('keydown', handleKeydown)
  // 侧键/中键也能绑「返回」，同样提前注册；捕获阶段抢先于 WebView2 的默认行为。
  window.addEventListener('mousedown', handleReaderMouseDown, true)
  window.addEventListener('auxclick', handleReaderAuxClick, true)
  window.addEventListener('mouseup', handleReaderMouseUpForHotkey, true)
  syncViewportSize()
  if (!store.book) {
    const restored = await store.restorePersistedSession()
    // 恢复期间用户可能已按「返回」离开，别再启动阅读会话。
    if (readerViewUnmounted) return
    if (!restored) {
      router.replace('/')
      return
    }
    appStore.showToast('已恢复最近阅读的离线章节', 'success')
  }
  appStore.startReadingSession(store.book?.bookUrl, store.book?.name, store.book?.author)
  void store.fetchBookmarks()
  void store.ensureChineseConverterLoaded()
  void store.fetchCustomFonts().catch(() => undefined)
  // 「加入书架」入口要判断这本书在不在书架。直接开书进来时书架可能还没拉过，
  // 这里补一次；失败也无所谓 —— 判定会保持 `unknown`，入口不显示。
  if (!shelfStore.loaded) {
    // prefetch: false —— 这里只为判断「这本书在不在书架」，不需要顺带让后端
    // 联网补抓整个书架的目录缓存（见 bookshelf store 的说明）。
    void shelfStore.fetchBooks({ prefetch: false }).catch(() => undefined)
  }
  await waitForChapterListReady()
  if (readerViewUnmounted) return
  if (!store.loading && store.chapters.length && !store.content) {
    await store.loadChapter(store.currentIndex).catch(() => undefined)
    if (readerViewUnmounted) return
  }
  // 直接进入阅读器(含刷新恢复)时正文已经就位, 不会再触发 store.content 的
  // 变化监听 —— 本地 PDF 的页面渲染要在这里补一次。
  void renderPdfPagesIfNeeded()
  loadSavedReadingPosition()
  window.addEventListener('wheel', handleReaderWheel, { passive: false })
  window.addEventListener('click', closeReaderContextMenu)
  // 书源图片气泡的 click 脚本(捕获阶段, 抢在翻页逻辑之前)
  document.addEventListener('click', handleSourceImageClick, true)
  document.addEventListener('click', handleLocalEpubLinkClick, true)
  document.addEventListener('touchend', handleTouchEndSelection)
    document.addEventListener('selectionchange', handleSelectionChange)
    checkMedia()
    window.addEventListener('resize', checkMedia)
    window.addEventListener('resize', measureTtsPanelInset)
    window.addEventListener(APP_VIEWPORT_CHANGE_EVENT, handleViewportChange)
    window.addEventListener('pagehide', handlePageHide)
    window.addEventListener('beforeunload', handleBeforeUnload)
    document.addEventListener('visibilitychange', handleVisibilityChange)
    // 悬停展开: 桌面指针环境启用。迷你模式不启用(见 supportsHoverPointer 的注释),
    // 因此还要监听 miniMode 变化 —— 切进小窗时退出悬停模式, 切回来再恢复。
    hoverMediaQuery = window.matchMedia('(hover: hover) and (pointer: fine)')
    hoverMediaQuery.addEventListener('change', syncHoverPointerSupport)
    syncHoverPointerSupport()
    hoverSupportStop = watch(
      [() => appStore.miniMode, () => config.value.hoverRevealControls],
      ([, hoverReveal]) => {
        syncHoverPointerSupport()
        // 用户刚关掉悬停展开时, 已弹出的工具栏要一并收起: 指针此后不再触发展开/收起
        // 判定, 留在屏幕上的那条工具栏只能靠点击正文中部才能关掉。
        if (!hoverReveal && showControls.value && !store.activePanel) showControls.value = false
      },
    )
    store.fetchVoices()
  applySystemTheme(
    store.isNight ? 'dark' : appStore.theme,
    store.currentTheme.body,
    { transparentBackground: true },
  )
  if (typeof window !== 'undefined' && window.speechSynthesis) {
    window.speechSynthesis.onvoiceschanged = () => store.fetchVoices()
  }
  speechTimerTicker = window.setInterval(() => {
    speechTimerNow.value = Date.now()
  }, 15000)
  await replaceRulesReady
  scheduleRefreshOfflineCacheState()
  updateHorizontalMetrics()
  updateReaderLineInset()
  await rebuildHorizontalPages()
  // 挂载期结束: 此后 resize 才允许触发重新分页。
  mounted = true
  scrollContainerRef.value?.querySelectorAll('img').forEach((image) => {
    if (!isHorizontalPageMode.value) {
      settleReaderImageLayout(image)
    }
    queueLoadedImagePagination(image)
  })
  // 章节列表 watcher(2114)可能已完成初始化并应用了位置恢复; 这里只在列表
  // 尚未初始化时补一次, 否则重复初始化会把已恢复的视口拽回章节开头。
  if (isContinuousMode.value && !continuousChapters.value.length) {
    await initializeContinuousChapters(store.currentIndex, false)
  }
  restoreInitialLandingAfterLayout()
})

onUnmounted(() => {
    readerViewUnmounted = true
    persistReadingProgressKeepalive()
    appStore.stopReadingSession()
  disposePdfPages?.()
  disposePdfPages = null
  // 离开阅读器: PDF 文档不再需要, 释放它占的内存
  if (store.book?.bookUrl) void releasePdfBook(store.book.bookUrl)
  cancelPageScrollAnimation(scrollContainerRef.value)
  resetScrollProgressQueue()
  window.removeEventListener('keydown', handleKeydown)
  window.removeEventListener('wheel', handleReaderWheel)
  window.removeEventListener('mousedown', handleReaderMouseDown, true)
  window.removeEventListener('auxclick', handleReaderAuxClick, true)
  window.removeEventListener('mouseup', handleReaderMouseUpForHotkey, true)
  window.removeEventListener('click', closeReaderContextMenu)
  document.removeEventListener('click', handleSourceImageClick, true)
  document.removeEventListener('click', handleLocalEpubLinkClick, true)
  document.removeEventListener('touchend', handleTouchEndSelection)
    document.removeEventListener('selectionchange', handleSelectionChange)
    window.removeEventListener('resize', checkMedia)
    window.removeEventListener('resize', measureTtsPanelInset)
    window.removeEventListener(APP_VIEWPORT_CHANGE_EVENT, handleViewportChange)
    window.removeEventListener('pagehide', handlePageHide)
    window.removeEventListener('beforeunload', handleBeforeUnload)
    document.removeEventListener('visibilitychange', handleVisibilityChange)
  if (speechTimerTicker) clearInterval(speechTimerTicker)
  if (restorePositionTimer) clearTimeout(restorePositionTimer)
  if (persistPositionTimer) clearTimeout(persistPositionTimer)
  if (legadoPositionRestoreTimer) clearTimeout(legadoPositionRestoreTimer)
  if (refreshOfflineCacheStateTimer) clearTimeout(refreshOfflineCacheStateTimer)
  if (horizontalRebuildTimer) clearTimeout(horizontalRebuildTimer)
  if (horizontalPageTurnTimer !== null) {
    clearTimeout(horizontalPageTurnTimer)
    horizontalPageTurnTimer = null
  }
  if (localChapterLoadingTimer !== null) {
    clearTimeout(localChapterLoadingTimer)
    localChapterLoadingTimer = null
  }
  hoverSupportStop?.()
  hoverSupportStop = null
  hoverMediaQuery?.removeEventListener('change', syncHoverPointerSupport)
  hoverMediaQuery = null
  hoverPointerInZone = false
  hoverPointerOnControls = false
  hoverRevealSuppressed = false
  cancelHoverHide()
  clearRestoreStabilizers()
  disposeSelection()
  disposeContinuousReading()
  disposeAutoPlayback()
  store.releaseTTSResources()
  store.releaseTransientContent()
  if (typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window) {
    void import('@tauri-apps/api/core')
      .then(({ invoke }) => invoke('trim_app_memory'))
      .catch(() => undefined)
  }
  if (typeof window !== 'undefined' && window.speechSynthesis) {
    window.speechSynthesis.onvoiceschanged = null
  }
  // 离开阅读页必须把 html/body/#app 的不透明底色还原。阅读页期间它们是透明的，
  // 而原生窗口本身允许透明（.transparent(true)）：只靠外壳背景遮盖时，任何一帧
  // 的间隙都会直接透出桌面，表现为退回书架时闪一下。
  applySystemTheme(appStore.theme)
  store.closePanel()
  // 工具栏可见性是持久化的 store 状态: 不清掉的话, 在「工具栏已呼出」的状态下
  // 退出阅读页, 下次进来工具栏会默认展开, 而不是干净的全屏阅读态。
  store.readerControlsVisible = false
})

// 开关切换后页起点序列会变化，旧的分页缓存和连续阅读页起点历史都不能再用；
// 否则下一次向上翻会退到旧规则记录的页顶，和当前页首差一行。
watch(() => config.value.keepPreviousPageLastLine, () => {
  const container = scrollContainerRef.value
  clearContinuousPageHistory(container)
  lastContinuousPageTarget = null
  invalidateReaderPageLayoutCache(container)
  updateReaderPageBottomClip(container)
})

watch(() => config.value.readMethod, async () => {
  clearSelectionState()
  clearReaderPageBottomClip(true)
  invalidateReaderPageLayoutCache(scrollContainerRef.value)
  if (isContinuousMode.value) {
    await initializeContinuousChapters(store.currentIndex, false)
  } else {
    clearContinuousChapters()
    await nextTick()
    if (scrollContainerRef.value) {
      scrollContainerRef.value.scrollTo({ top: 0, left: 0, behavior: 'auto' })
    }
  }
  if (isHorizontalPageMode.value && scrollContainerRef.value) {
    resetHorizontalPagePosition()
  }
  await rebuildHorizontalPages()
  scheduleRestoreReadingPosition()
})

watch(() => store.currentIndex, () => {
  // 上一章遗留的滚动进度不能再写进新章（切换瞬间事件与定时器仍在飞）。
  resetScrollProgressQueue()
  const container = scrollContainerRef.value
  // 连续阅读的 currentIndex 是滚动反推出来的：跨章那一页的补间还在跑，但
  // DOM 和视口都没重建。此时清裁剪会把补间的收尾更新作废，表现就是卡在
  // 两章之间只挪一小段；补间结束后 handleScroll 会正常重算裁剪。
  if (!shouldKeepContinuousPageHistory(container)) {
    // 连续阅读的跨章是滚动反推的，不能取消补间；分页模式的换章则是真的重建，
    // 旧补间目标已失效，照旧取消。
    clearReaderPageBottomClip(!isContinuousMode.value)
    clearContinuousPageHistory(container)
    lastContinuousPageTarget = null
  }
  invalidateReaderPageLayoutCache(container)
  loadedReaderImageSizes.clear()
  if (!isHorizontalPageMode.value) return
  // 换章必须先置位, **不能**只靠上面那个按差值判断的 watch: 这里是"换章"这个事实的
  // 唯一权威信号, 而差值不可靠 —— 本章只有 2 页时末页索引是 1, 清 0 的差值恰好为 1,
  // 会被它的 `<= 1` 判成普通翻页, 于是画面仍用「动画时长」从第 2 页滑回第 1 页
  // (方向与用户按的"下一页"相反), 再硬切到新章首页 —— 不连贯只是换了形态。
  beginHorizontalJump(true)
  resetHorizontalPagePosition()
  void rebuildHorizontalPages().then(applyPendingPrevChapterLanding)
})

// 排版参数变化(字号/行高/段距/页宽/首行缩进)会重新分页, 页数与页边界都变了。
// 按**阅读进度比例**把位置映射到新分页, 而不是一律回到第一页 —— 否则在设置里
// 拖一下字号或页宽就会跳回本章开头, 还会把这个 0 进度写回书架。
watch(
  [() => config.value.fontFamily, () => config.value.fontSize, () => config.value.fontWeight, () => config.value.lineHeight, () => config.value.paragraphSpacing, () => config.value.firstLineIndent, () => config.value.pageWidth, () => config.value.pageVerticalPadding],
  () => {
    clearReaderPageBottomClip(true)
    invalidateReaderPageLayoutCache(scrollContainerRef.value)
    // 字号/行高变了，行高整数倍的可视高度也要重算。
    updateReaderLineInset()
    if (!isHorizontalPageMode.value) return
    const previousMax = Math.max(0, horizontalPages.value.length - 1)
    const progress = previousMax > 0 ? horizontalPageIndex.value / previousMax : 0
    void rebuildHorizontalPages().then(() => {
      if (!isHorizontalPageMode.value) return
      // 未兑现的跨章回退落位优先: 这次重建可能就是它唯一的机会(用户恰好在"进上一章"
      // 的窗口里改了字号, 后面不会再有 rebuild 来兑现)。而下面算出的 progress 来自
      // **旧章**的索引比例, 写回去会把用户从"上一章末页"拉到按比例映射的位置, 极端
      // 情况就是回标题页 —— 本次要修的 bug 本身。
      // 只有真的兑现了才让路; 还不能兑现(正文没到/页数还是旧章的)就照常走比例映射。
      if (applyPendingPrevChapterLanding()) return
      // 远端进度正在精确恢复时不要抢位置, 交给那套机制。
      if (pendingLegadoPageRestore.value) return
      horizontalPageIndex.value = readerPageIndexFromProgress(
        progress,
        horizontalPages.value.length,
      )
      syncHorizontalPageState()
    })
  },
)

// 正文换了(换章/原地刷新): 内容不同了, 从第一页重新开始。
//
// 页内搜索的高亮虽然也改正文 HTML, 但**不能**跟着一起清索引 —— 打开面板或每敲
// 一个字都把读者送回本章第一页是 bug。搜索引起的重分页由监听 [showSearch,
// searchQuery, ...] 的 watch 负责(见下方), 它不动位置; 跳转落位交给 locateSearchMatch。
watch(() => store.content, () => {
  const container = scrollContainerRef.value
  // 连续阅读跨章时 store.content 会切到新章正文，但连续 DOM 没重建；
  // 在途补间还在跑，这里清裁剪会把它的收尾更新作废。
  if (!shouldKeepContinuousPageHistory(container)) {
    clearReaderPageBottomClip(!isContinuousMode.value)
    clearContinuousPageHistory(container)
    lastContinuousPageTarget = null
  }
  invalidateReaderPageLayoutCache(container)
  loadedReaderImageSizes.clear()
  void renderPdfPagesIfNeeded()
  if (!isHorizontalPageMode.value) return
  if (!pendingLegadoPageRestore.value) horizontalPageIndex.value = 0
  // 跨章回退时正文到达触发的这次重建, 才是"新章分页就绪"的主路径(见
  // applyPendingPrevChapterLanding); 上面刚把索引清 0, 这里紧接着兑现落位。
  void rebuildHorizontalPages().then(applyPendingPrevChapterLanding)
})

watch(() => store.currentIndex, async () => {
  loadSavedReadingPosition()
  if (!store.isSpeaking) {
    clearReadingClass()
  }
  if (isContinuousMode.value) {
    // 连续阅读不再无限保留已读章节：固定窗口裁剪，避免 DOM/正文一直增长。
    // 延迟执行以避开滚动和翻页补间，裁剪命令的滚动补偿不应和用户争夺视口。
    scheduleContinuousPrune()
  }
  if (!isContinuousMode.value && config.value.enablePreload) {
    store.preloadAroundChapter(store.currentIndex)
  }
  // 连续阅读(含隐藏已读)此前完全没接入预加载: 取正文走 buildContinuousChapter,
  // 既不触发上面的分支, 也不经过 loadChapter, 「预加载」开关在这里等于无效。
  // 按列表尾部预载下游, 让下一章在滚到之前就已经躺在缓存里。
  if (isContinuousMode.value && config.value.enablePreload) {
    preloadContinuousAhead()
  }
  if (isContinuousMode.value && !suppressContinuousSync.value) {
    await syncContinuousToStoreState()
  }
  scheduleRefreshOfflineCacheState()
  scheduleRestoreReadingPosition()
})

watch(
  [() => store.chapters.length, () => store.chaptersLoading, () => store.loading, isContinuousMode],
  async ([chapterCount, chaptersLoading, loadingNow, continuousMode]) => {
    if (!continuousMode || !chapterCount || chaptersLoading || loadingNow || continuousChapters.value.length) return
    await initializeContinuousChapters(store.currentIndex, false)
    // 打开书籍期间位置恢复的重试预算(~1 秒)可能被目录网络耗时耗尽,
    // 章节就绪后在这里重新读取保存位置再调度恢复。
    loadSavedReadingPosition()
    scheduleRestoreReadingPosition()
  },
  { immediate: true },
)

watch(() => store.content, () => {
  if (isContinuousMode.value) {
    const current = getContinuousChapter(store.currentIndex)
    if (current) {
      // 自然翻章时 store.content 就是当前章节原本的正文，重复 format 一遍
      // 长章节会在章节边界造成一次可感知的卡顿；只有正文真变了才重渲染。
      if (current.content !== store.content) {
        current.content = store.content
        current.html = renderChapterHtml(store.content)
      }
      void nextTick(() => {
        scrollContainerRef.value?.querySelectorAll('img').forEach((image) => {
          settleReaderImageLayout(image)
          queueLoadedImagePagination(image)
        })
      })
    } else if (store.content) {
      void initializeContinuousChapters(store.currentIndex, false)
    }
  }
  handleContentUpdated()
  scheduleRefreshOfflineCacheState()
  scheduleRestoreReadingPosition()
})

/**
 * 原地刷新后正文长度可能变化, 章节 section 高度随之改变, 视口会被重排挤走。
 * 这里按刷新前的章节内进度把视口锚回同一位置; 因为索引与进度都没变, 恢复的
 * 一定是刷新前那一章, 不会再被 handleScroll 判成上一章。
 */
watch(() => store.contentRefreshToken, async () => {
  // 原地刷新(净化规则改动等)会重建正文 DOM: PDF 的 canvas 一并重画
  void renderPdfPagesIfNeeded()
  if (!isContinuousMode.value) return
  // DOM 重排后旧行盒/页起点都不再有效。
  clearContinuousPageHistory(scrollContainerRef.value)
  lastContinuousPageTarget = null
  const index = store.currentIndex
  const progress = store.chapterScrollProgress
  // 刷新期间不让 handleScroll 用重排中的 offsetTop 反推当前章。
  suppressContinuousScrollSyncUntil = Date.now() + 700
  suppressContinuousAutoLoadUntil = Date.now() + 700
  markSkipPositionRestore(index)
  await nextTick()
  if (typeof window !== 'undefined') {
    await new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()))
  }
  if (store.currentIndex !== index) return
  scrollToContinuousChapter(index, false, progress)
})

watch(() => store.loading, (loading) => {
  if (!loading && !store.restoringLegadoProgress && pendingRestorePosition.value) {
    scheduleRestoreReadingPosition()
  }
})

watch(() => store.book?.bookUrl, (_next, previous) => {
  // 换书(阅读器内切书、不重挂载)时清掉上一本残留的跳过标记与落位意图。
  // 标记现在是"命中的那一次进入即作废"的计数消费, 没有时间兜底: 换书后若
  // 恰好进入同号章节, 残留标记会误豁免那一次本该恢复的位置。
  resetScrollProgressQueue()
  skipPositionRestoreIndex = null
  clearPendingPrevChapterLanding()
  clearContinuousPageHistory(scrollContainerRef.value)
  lastContinuousPageTarget = null
  // PDF 文档按 bookUrl 常驻内存, 换书时释放上一本, 否则整本 PDF 一直占着。
  if (previous) void releasePdfBook(previous)
  loadSavedReadingPosition()
  scheduleRefreshOfflineCacheState()
})

watch(() => store.restoringLegadoProgress, (restoring) => {
  if (!restoring) {
    if (pendingLegadoPageRestore.value) {
      scheduleRestoreReadingPosition()
    } else if (pendingRestorePosition.value) {
      scheduleRestoreReadingPosition()
    }
  }
})

watch(() => store.legadoPositionRestore, (restore) => {
  if (!restore) {
    pendingLegadoPageRestore.value = null
    legadoPositionRestoreAttempts = 0
    if (legadoPositionRestoreTimer) {
      clearTimeout(legadoPositionRestoreTimer)
      legadoPositionRestoreTimer = null
    }
    return
  }
  pendingLegadoPageRestore.value = {
    index: restore.index,
    position: restore.position,
    progress: restore.progress,
    token: restore.token,
  }
  pendingRestorePosition.value = null
  pendingRestoreAttempts = 0
  legadoPositionRestoreAttempts = 0
  legadoPositionRestoreSettling = false
  clearRestoreStabilizers()
  scheduleLegadoPositionRestore()
}, { immediate: true })

watch([showSearch, searchQuery, () => config.value.paragraphSpacing, () => config.value.firstLineIndent, () => config.value.chineseMode, () => store.replaceRules], () => {
  if (isContinuousMode.value) {
    syncContinuousChapterHtml()
  }
  // 左右分页渲染的是 horizontalPages 快照, 不像纵向/连续模式那样直接跟随
  // formattedContent。简繁或净化规则变化后必须重新分页, 否则页面一直显示旧正文。
  if (isHorizontalPageMode.value) {
    void rebuildHorizontalPages()
  }
  handlePresentationUpdated()
})

watch(() => config.value.selectAction, (value) => {
  if (value !== 'popup') {
    clearSelectionState()
  }
})

watch(() => store.isSpeaking, (speaking) => {
  if (speaking && !ttsPanelDismissed.value) {
    showTTSPanel.value = true
  }
  if (!speaking && !store.isAutoScrolling) {
    clearReadingClass()
  }
})

watch(
  [() => store.isNight, () => store.currentTheme.body, () => appStore.theme],
  ([isNight, body]) => {
    applySystemTheme(isNight ? 'dark' : appStore.theme, body, { transparentBackground: true })
  },
  { immediate: true },
)
</script>

<style scoped>
.reader-view {
  height: 100%;
  width: 100%;
  display: flex;
  position: relative;
  overflow: hidden;
  isolation: isolate;
  /* 阅读页本身完全透明：背景图与主题色由 App 外壳整窗统一铺，
   * 标题栏也透出同一层，图片才能连续不被分割。 */
  background: transparent;
  transition: background 0.3s, color 0.3s;
  padding-top: var(--safe-area-top);
  box-sizing: border-box;
}

.reader-view.initial-landing-pending .chapter-content,
.reader-view.initial-landing-pending .continuous-reading {
  visibility: hidden;
  opacity: 0;
}

.reader-view .chapter-content,
.reader-view .continuous-reading {
  opacity: 1;
  transition: opacity 160ms var(--ease-out);
}

.reader-view.disable-system-callout .chapter-text,
.reader-view.disable-system-callout .horizontal-page-content,
.reader-view.disable-system-callout .continuous-reading {
  -webkit-touch-callout: none;
}

.auto-reading-status {
  position: absolute;
  right: calc(24px + var(--safe-area-right));
  bottom: calc(16px + var(--safe-area-bottom));
  z-index: 31;
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 38px;
  max-width: calc(100% - 96px);
  padding: 5px 5px 5px 12px;
  border: 1px solid color-mix(in srgb, var(--auto-status-color) 14%, transparent);
  border-radius: 14px;
  background: color-mix(in srgb, var(--auto-status-bg) 88%, transparent);
  color: var(--auto-status-color);
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.14);
  backdrop-filter: blur(18px) saturate(120%);
  -webkit-backdrop-filter: blur(18px) saturate(120%);
  transition: bottom 0.2s ease;
}

.auto-reading-status.controls-open {
  bottom: calc(78px + var(--safe-area-bottom));
}

.auto-reading-indicator {
  width: 7px;
  height: 7px;
  flex: 0 0 auto;
  border-radius: 50%;
  background: var(--color-primary);
  box-shadow: 0 0 0 4px color-mix(in srgb, var(--color-primary) 16%, transparent);
  animation: auto-reading-pulse 1.8s ease-in-out infinite;
}

.auto-reading-mode {
  color: color-mix(in srgb, var(--auto-status-color) 62%, transparent);
  font-size: 12px;
  line-height: 1;
}

.auto-reading-status button {
  width: 28px;
  height: 28px;
  flex: 0 0 auto;
  display: grid;
  place-items: center;
  border-radius: 9px;
  background: color-mix(in srgb, var(--auto-status-color) 8%, transparent);
  transition: background 0.18s ease, transform 0.18s ease;
}

.auto-reading-status button:hover {
  background: color-mix(in srgb, var(--auto-status-color) 14%, transparent);
}

.auto-reading-status button:active {
  transform: scale(0.94);
}

.auto-reading-status button span {
  width: 9px;
  height: 9px;
  border-radius: 2px;
  background: currentColor;
}

@keyframes auto-reading-pulse {
  0%, 100% { opacity: 0.65; }
  50% { opacity: 1; }
}

.reader-drawer.with-custom-background,
.selection-menu.with-custom-background,
.drawer-translucent {
  backdrop-filter: blur(20px) saturate(120%);
  -webkit-backdrop-filter: blur(20px) saturate(120%);
}

.reader-scroll-container {
  flex: 1;
  height: 100%;
  overflow-y: auto;
  overflow-anchor: none;
  position: relative;
  /* 必须是 auto: 平滑由 utils/readerPaging 的显式补间提供, 时长受「动画时长」
   * 设置控制。若这里保留 smooth, 赋 scrollTop 会被浏览器转成时长不可控的
   * 原生平滑动画, 设置项就永远不起作用(自动滚动当初也是为此显式传 instant)。 */
  scroll-behavior: auto;
  overscroll-behavior: contain;
  -webkit-overflow-scrolling: touch;
  scrollbar-width: none;
  -ms-overflow-style: none;
  z-index: 2;
  /* 页底裁到整行边界由 JS 以内联 clip-path 按需给出（只有页底压到半行时才加），
     见 applyReaderPageBottomClip。这里不要写常驻的 clip-path：那会让滚动容器
     一直带着一个裁剪节点，滚动时整屏内容都要过裁剪，上下翻页会明显掉帧。 */
}

/* 左右分页是"一屏一页"的分页快照，页内内容按测量切好，不存在被页底切断的行，
   所以关掉纵向的页底裁剪。 */
.reader-scroll-container.horizontal-page-mode {
  overflow-x: hidden;
  overflow-y: hidden;
  touch-action: pan-y pinch-zoom;
  overscroll-behavior: none;
}

/* 听书面板浮在正文之上、不参与滚动。分页模式下正文高度恒等于一屏,
   被面板压住的那几行永远翻不出来, 所以面板在时给容器让出底部空间:
   容器变矮 → clientHeight 变小 → 分页重建时按更矮的页高重新切页,
   最后一行落在面板上方而不是被它盖住。 */
.reader-scroll-container.tts-panel-open {
  padding-bottom: var(--tts-panel-inset, 0px);
  box-sizing: border-box;
}

/* Hide scrollbar */
.reader-scroll-container::-webkit-scrollbar {
  width: 0;
  height: 0;
  display: none;
}
.reader-scroll-container::-webkit-scrollbar-thumb {
  background: rgba(0,0,0,0.1);
  border-radius: 4px;
}
.reader-view[style*="background: #1a1a2e"] .reader-scroll-container::-webkit-scrollbar-thumb {
  background: rgba(255,255,255,0.1);
}

.content-loading {
  display: flex;
  align-items: center;
  justify-content: center;
  height: 100%;
}

.offline-banner {
  position: sticky;
  top: 0;
  z-index: 6;
  margin: 0 auto;
  width: min(100%, 880px);
  padding: 10px 16px;
  background: rgba(201, 127, 58, 0.12);
  color: var(--color-primary);
  border-bottom: 1px solid rgba(201, 127, 58, 0.18);
  font-size: 13px;
  line-height: 1.5;
  text-align: center;
  backdrop-filter: blur(6px);
}

/* 打开书失败的错误态。占满阅读区、居中，与加载动画同一个位置，
   让"转圈"和"失败"在视觉上是同一个坑位的两种状态。 */
.book-load-error {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  height: 100%;
  padding: 40px 24px;
  text-align: center;
}

.book-load-error-title {
  margin: 0;
  font-size: 16px;
  font-weight: 600;
  color: var(--color-primary);
}

.book-load-error-message {
  margin: 0;
  max-width: 460px;
  font-size: 13px;
  line-height: 1.6;
  opacity: 0.72;
  word-break: break-word;
}

.book-load-error-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 10px;
  margin-top: 8px;
}

.book-load-error-btn {
  min-width: 96px;
  padding: 8px 18px;
  border-radius: 999px;
  border: 1px solid currentColor;
  background: transparent;
  color: inherit;
  font-size: 13px;
  opacity: 0.7;
  cursor: pointer;
}

.book-load-error-btn:hover { opacity: 1; }

.book-load-error-btn.primary {
  border-color: transparent;
  background: var(--color-primary);
  color: #fff;
  opacity: 1;
}

.loading-spinner {
  width: 32px;
  height: 32px;
  border: 3px solid rgba(0,0,0,0.1);
  border-top-color: var(--color-primary);
  border-radius: 50%;
  animation: spin 1s linear infinite;
}
.reader-view[style*="background: #1a1a2e"] .loading-spinner {
  border-color: rgba(255,255,255,0.1);
  border-top-color: var(--color-primary);
}

@keyframes spin {
  to { transform: rotate(360deg); }
}

.chapter-content {
  margin: 0 auto;
  padding: 80px 24px;
  min-height: 100%;
}

.chapter-content.horizontal-page-article {
  margin: 0;
  height: 100%;
  min-height: 100%;
  /* 分页模式下宽度恒为一页(不再是 max-content 的超宽横带)。 */
  width: var(--reader-page-step);
  min-width: var(--reader-page-step);
  padding: 0;
}

.horizontal-page-layout {
  width: var(--reader-page-step);
  min-width: var(--reader-page-step);
  height: 100%;
}

.horizontal-content-page {
  width: var(--reader-page-step);
  min-width: var(--reader-page-step);
  height: 100%;
  min-height: 100%;
  padding: 0;
  box-sizing: border-box;
}

/* 分页视口: 尺寸恒为一页, 且**裁剪**掉溢出的一页。
   裁剪不只是为了视觉 —— 它同时把这一层的绘制/光栅边界钉在「一屏」大小。
   早先这里是 `display:flex; width:max-content`, 整章所有页横向排成一条超宽横带
   (10 页 × 1174 = 14675px), 再由父层整体 translate3d 平移; WebView2 对这么大的
   合成层只能分块光栅, 换章后旧块有时不失效, 于是屏幕上残留上一章同页码位置的
   文字位图 —— 它不在 DOM 里(选不中), 改窗口大小或重进阅读页才恢复。 */
.horizontal-pages {
  position: relative;
  width: 100%;
  height: 100%;
  min-height: 100%;
  overflow: hidden;
}

.horizontal-pages.page-selection-hidden .horizontal-page,
.horizontal-pages.page-selection-hidden .horizontal-page * {
  user-select: text;
  -webkit-user-select: text;
}

/* 一页 = 一屏：宽度恒等于容器宽(--reader-page-step 由 JS 写为容器宽)。
   正文的**行宽**由里面的 .horizontal-page-content 单独控制, 并在页内居中,
   所以宽窗口下是「正文居中 + 两侧留白」, 而不是一屏并排显示两页。
   这里的左右 padding 必须与 useHorizontalPaging 的 HORIZONTAL_PAGE_SIDE_PADDING
   保持一致 —— 那边用它算行宽的可用宽度, 不一致会让测量与实际排版不符。

   每页**各自**用 transform 定位(见 horizontalPageTransform): 当前页位移为 0,
   其余页平移 ±n 个屏宽。这样每个合成层都只有一页大小, 不存在超宽层; 翻页动画
   仍然是「旧页滑出、新页滑入」, 观感与整体平移一致。 */
.horizontal-page {
  position: absolute;
  top: 0;
  left: 0;
  width: var(--reader-page-step);
  min-width: var(--reader-page-step);
  height: 100%;
  min-height: 100%;
  padding: var(--reader-page-vertical-padding) var(--reader-side-padding);
  box-sizing: border-box;
  transition-property: transform;
  transition-timing-function: cubic-bezier(0.22, 0.61, 0.36, 1);
  /* will-change 由 horizontalPageWillChange 逐页给出(只有参与滑动的相邻页需要),
     不要在这里写死: 那会让每一页都常驻一个视口大小的光栅层。 */
}

.continuous-reading {
  margin: 0 auto;
  /* 上下各加一份行高对齐留白：让可视正文高度成为行高整数倍，
     页顶页底才能同时落在整行边界。 */
  padding: calc(32px + var(--reader-line-inset, 0px)) 0 calc(80px + var(--reader-line-inset, 0px));
}

.continuous-chapter {
  min-height: auto;
  padding-top: 48px;
  padding-bottom: 24px;
}

.chapter-title {
  font-size: 1.6em;
  font-weight: 700;
  margin-bottom: 2em;
  text-align: center;
  line-height: 1.4;
}

/* 卷标题章（`第一卷` 之类）在连续阅读里的分隔块。
   章名照常由 `.chapter-title` 渲染（与普通章节一致），这里只把上下间隔拉开，
   让"进入新一卷"在长滚动里看得出来；卷章不画正文区，见模板。 */
.continuous-volume {
  margin: 2.5em 0 1.5em;
}

/* 净化脚本未执行时的降级提示：低调但看得见，跟着正文字号走。 */
.replace-rule-degraded {
  margin: -1em 0 2em;
  padding: 8px 12px;
  border-radius: 8px;
  border: 1px solid var(--color-warning-border, rgba(217, 119, 6, 0.35));
  background: var(--color-warning-bg, rgba(217, 119, 6, 0.08));
  color: var(--color-warning-text, #b45309);
  font-size: 0.85em;
  line-height: 1.6;
}

.replace-rule-degraded-link {
  margin-left: 4px;
  padding: 0;
  border: 0;
  background: none;
  color: inherit;
  font: inherit;
  text-decoration: underline;
  cursor: pointer;
}

/* 章节加载阶段：浮层形式，横向分页/普通/连续三种模式共用 */
.chapter-loading-stage {
  position: fixed;
  top: 72px;
  left: 50%;
  transform: translateX(-50%);
  /* 高于左抽屉弹层与阅读工具栏，保证任何时刻都看得见 */
  z-index: 200;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 16px;
  border-radius: 999px;
  font-size: 13px;
  line-height: 1.2;
  box-shadow: 0 6px 18px rgba(0, 0, 0, 0.18);
  /* 不拦截点击，避免挡住翻页/菜单手势 */
  pointer-events: none;
}

.chapter-loading-spinner {
  width: 12px;
  height: 12px;
  flex-shrink: 0;
  border: 2px solid currentColor;
  border-top-color: transparent;
  border-radius: 50%;
  animation: chapter-loading-spin 0.8s linear infinite;
}

@keyframes chapter-loading-spin {
  to {
    transform: rotate(360deg);
  }
}

.chapter-text {
  /* 透明度只作用于文字色，图片与布局不受影响。子元素统一继承这个合成色，
     避免正文里的 span/strong 仍用实色。 */
  color: color-mix(
    in srgb,
    var(--reader-text-color) calc(var(--reader-text-opacity, 1) * 100%),
    transparent
  );
  word-break: normal;
  overflow-wrap: anywhere;
  text-align: justify;
  user-select: text;
  -webkit-user-select: text;
  -webkit-touch-callout: default;
}

/* 本地 PDF: 每个占位块就是原书的一页, 由 pdf.js 画成 canvas。
   渲染前先占住约一页的比例, 避免图片插入时正文跳动。 */
.pdf-page {
  display: flex;
  justify-content: center;
  margin: 0 auto 12px;
  max-width: 100%;
  background: #fff;
  box-shadow: 0 1px 4px rgba(0, 0, 0, 0.12);
  min-height: 60vh;
  align-items: center;
}

.pdf-page-canvas {
  display: block;
  max-width: 100%;
  height: auto;
}

.pdf-page.pdf-page-ready {
  min-height: 0;
}

.pdf-page.pdf-page-missing {
  min-height: 120px;
  background: transparent;
  box-shadow: none;
}

.pdf-page.pdf-page-missing::after {
  content: '本页无法显示';
  color: #999;
  font-size: 0.9em;
}

/* 页内正文列：宽度 = 行宽(「页面宽度」设置, 由 JS 写进 --reader-text-width)。
   `margin: 0 auto` 让它在页宽大于行宽时居中, 因此宽窗口下呈现为
   「正文居中 + 两侧留白」, 而不是一屏并排显示两页。 */
.horizontal-page-content {
  width: var(--reader-text-width, 100%);
  max-width: 100%;
  margin: 0 auto;
  height: 100%;
  overflow: hidden;
  overflow-wrap: break-word;
  text-align: justify;
  word-break: normal;
  box-sizing: border-box;
}

:deep(.horizontal-page-content .horizontal-flow-title) {
  margin: 0 0 1em 0;
  font-size: 1.5em;
  line-height: 1.35;
  font-weight: 700;
  text-align: center;
  break-inside: avoid;
}

:deep(.horizontal-page-content p:first-child) {
  margin-top: 0 !important;
}

:deep(.horizontal-page-content p:last-child) {
  margin-bottom: 0 !important;
}

/* 本地 EPUB 的段落间距。
 *
 * 原书样式在导入时已被作用域化成 `.epub-chapter-content ...` 并注入 head, 它的
 * `p { margin: ... }` 会盖掉阅读器的默认值。用户设置必须显式压过原书 —— 参考
 * 手机端 EpubDirectDocumentBuilder 注入的
 *   :where(p){margin-top:0;margin-bottom:<paragraphSpacing>}
 * 这里用带容器的一条把特异性提到 (0,3,1), 高于常见的原书 p 规则。
 *
 * 值取模板写在 `.chapter-text` 上的 `--p-spacing`(em): 改设置时 CSS 变量即时
 * 生效。不能像书源那样在 formatChapterHtml 里写内联 margin —— EPUB 分支的
 * formattedContent 不读 paragraphSpacing, 纵向模式要等换章才会重算。
 *
 * 左右分页会把 `.epub-chapter-content` 容器展开, 这条规则随之失效; 分页端
 * 在 buildHorizontalBlocks 里给每个 p 写内联 margin(测量容器不在 scoped 作用域
 * 内, 必须和实际页面用同一份几何)。 */
:deep(.chapter-text .epub-chapter-content p) {
  margin-top: 0;
  margin-bottom: var(--p-spacing);
}

/* 本地 EPUB 的段落行高。
 *
 * 原书常把 line-height 写在 `.epub-chapter-content` 容器或 `p`/`div` 的类上
 * (例如 130%、1.7), 它们会盖掉从 `.chapter-content` 继承下来的阅读器行高,
 * 表现为"某些 EPUB 的段落行高设置无效"。
 *
 * 容器恢复成用户行高, 让标题和其他内容使用阅读器设置; 正文段落由
 * applyEpubFirstLineIndent 打上 `reader-prose-line-height` 类后也使用同一个
 * CSS 变量。只标记有文字的正文块, 不碰图片容器 —— 有些 EPUB 用
 * `div{line-height:0}` 消除图片底部的行盒空隙。
 *
 * 变量写在 `.chapter-text` 上(见模板), 改行高时不需要重算章节 HTML; 左右分页
 * 会把容器展开, 且测量容器不在 scoped 作用域里, CSS 规则/变量在测量端可能
 * 不生效; buildHorizontalBlocks 会再给正文块写内联 line-height, 保证测量与
 * 实际页一致。 */
:deep(.chapter-text .epub-chapter-content) {
  line-height: var(--reader-line-height, inherit) !important;
}

:deep(.chapter-text .epub-chapter-content .reader-prose-line-height) {
  line-height: var(--reader-line-height, inherit) !important;
}

:deep(.chapter-text .reading) {
  background: rgba(201, 127, 58, 0.12);
  border-radius: 10px;
  box-shadow: inset 0 0 0 1px rgba(201, 127, 58, 0.18);
}

/* 章名也在朗读队列里（第 0 段），高亮落在 `.chapter-title` 上。
   不加内边距，避免高亮出现和消失时标题高度变化带动正文跳动。 */
:deep(.chapter-title.reading),
:deep(.horizontal-flow-title.reading) {
  border-radius: 10px;
  background: rgba(201, 127, 58, 0.12);
  box-shadow: inset 0 0 0 1px rgba(201, 127, 58, 0.18);
}

/* 书源正文的图片。
 *
 * 两条都必须写:
 *  1. `max-width: 100%` —— 不溢出正文列。
 *  2. `height: auto` —— 书源图片自带 `width`/`height` 属性(一类源每张都有),
 *     只限宽不限高时, 浏览器会把**属性里的绝对高度**当最终高度: 一张
 *     1024x576 的图在 380px 宽的列里会被拉成 380x576, 严重变形。
 *
 * 加上 `height: auto` 后宽高比才交给浏览器按属性推导; 两个属性都可信时,
 * 图片加载前后可以按真实比例占位, 这正是 issue #21 所依赖的路径。 */
:deep(.chapter-text img) {
  max-width: 100%;
  height: auto;
}

/* 未知尺寸的正文图片在解码前没有可靠高度。不要用固定宽高比硬撑, 否则在线漫画的
   整页长图会被压成 16:9 横带; 留一块浅色底板表示正在加载即可。 */
:deep(.chapter-text img.reader-image-pending) {
  display: block;
  min-height: clamp(80px, 18vh, 160px);
  height: auto !important;
  aspect-ratio: auto !important;
  background: color-mix(in srgb, currentColor 8%, transparent);
}

/* 本地 EPUB 原书写死的文字颜色会覆盖主题色，正文统一继承主题色并保留透明度。 */
.reading-epub :deep(.chapter-text *) {
  color: inherit !important;
}

/* 本地 EPUB: 正文排版以原书 CSS 为准(原书规则随章节内联, 在 DOM 中位于本组件
   样式之后, 因此会覆盖这里的阅读器默认值)。这里只兜底图片不溢出容器。 */
:deep(.epub-chapter-content img),
:deep(.epub-chapter-content svg) {
  max-width: 100%;
  height: auto;
}

:deep(.chapter-text font),
:deep(.chapter-text big),
:deep(.chapter-text small),
:deep(.chapter-text [style*="font-size"]:not(.reader-prose-line-height)),
:deep(.chapter-text [style*="font-family"]:not(.reader-prose-line-height)) {
  font-size: inherit !important;
  font-family: inherit !important;
}

/* 清除原书内联行高, 但正文块自己会用内联 --reader-line-height 行高;
   不能因为这一条 inline 的 line-height 就把它身上的字号/字体也一并重置
   —— 遮天这类书会给 p 写 85%/75% 的字号。 */
:deep(.chapter-text [style*="line-height"]:not(.reader-prose-line-height)) {
  font-size: inherit !important;
  font-family: inherit !important;
  line-height: inherit !important;
}

.reader-view::selection,
.reader-view :deep(*)::selection {
  color: var(--reader-selection-color);
  background: var(--reader-selection-bg);
}

.horizontal-pages.page-selection-hidden .horizontal-page::selection,
.horizontal-pages.page-selection-hidden .horizontal-page :deep(*)::selection {
  color: inherit !important;
  background: transparent !important;
}

/* 书源正文的段首缩进。类打在 <p> 上(见 normalizeSourceParagraphBlocks),
 * 不限定标签, 保持与 p 段落一致的缩进行为。 */
:deep(.chapter-text .reader-indent) {
  text-indent: 2em !important;
}

/* 书源正文的默认无缩进。
 *
 * 这里用 `:where()` 把整条选择器的特异性压到 **0** —— 包括 Vue 的 scoped 属性
 * 选择器也一并被归零。原因: 这条兜底原本特异性 (0,2,1), 会压过本地 EPUB 的原书
 * 样式 `.epub-chapter-content p { text-indent: 2em }`(0,1,1), 把原书排版静默清零,
 * 表现为"EPUB 里首行缩进不生效"。
 *
 * 归零之后, 任何原书声明都能自然胜出(原书还写了 `p.foot`/`.sign` 等 text-indent:0
 * 的例外段落, 它们也一并恢复原意)。书源正文没有原书样式, 仍然得到无缩进;
 * 需要缩进的段落继续走上面那条 `.reader-indent`(带 !important)。
 *
 * 只改 CSS 特异性, 不碰 DOM 结构、不碰分页测量 —— 与正文截断问题完全无关。 */
:deep(:where(.chapter-text p)) {
  text-indent: 0;
}

/* 用户关闭「首行缩进」时, 连同原书的缩进一起压掉(明确要求, 优先于原书)。
 * div/section 等叶级段落也要覆盖 —— 只清 p 的话, 出版社把 text-indent 写在
 * .block/.para 这类 div 上的 EPUB 关掉开关后仍然会缩进。 */
:deep(.epub-chapter-content.reader-no-indent p),
:deep(.epub-chapter-content.reader-no-indent :is(div, section, article, blockquote, center)) {
  text-indent: 0 !important;
}

:deep(.chapter-text p) {
  user-select: text;
  -webkit-user-select: text;
}

.chapter-footer {
  margin-top: 60px;
  text-align: center;
  padding-bottom: 40px;
}

.continuous-loading-inline {
  text-align: center;
  padding: 18px 24px;
  opacity: 0.6;
  font-size: 13px;
}

.next-btn {
  padding: 12px 36px;
  border-radius: 30px;
  background: transparent;
  border: 1px solid currentColor;
  color: inherit;
  font-size: 14px;
  opacity: 0.6;
  cursor: pointer;
  transition: all 0.2s;
}

.next-btn:hover:not(:disabled) {
  opacity: 1;
  background: rgba(0, 0, 0, 0.05);
}

.next-btn:disabled {
  opacity: 0.2;
  cursor: not-allowed;
}

/* Slide Drawer Overlay */
.reader-overlay {
  position: fixed;
  top: var(--titlebar-height, 30px);
  right: 0;
  bottom: 0;
  left: 0;
  background: rgba(0,0,0,0.4);
  z-index: 40;
}

.reader-drawer {
  position: fixed;
  top: var(--titlebar-height, 30px);
  bottom: var(--safe-area-bottom);
  left: 0;
  width: min(340px, 85vw);
  box-sizing: border-box;
  padding-top: var(--safe-area-top);
  z-index: 50;
  /* 文字色由模板 inline style 给出(见 .reader-drawer 的 :style), 作为抽屉内
   * currentColor 取色的兜底 —— 目前依赖"每个子组件自己设 color: theme.fontColor",
   * 将来新增子组件忘记设置时, 文字色不会掉回应用主题的 --color-text。 */
  box-shadow: 4px 0 24px rgba(0,0,0,0.15);
  transition: background 0.3s;
}

/* 设置面板内容较宽(配色卡片 / 快捷键列表), 单独放宽抽屉;
 * 目录、书架等窄面板保持原宽度。 */
.reader-drawer.drawer-wide {
  width: min(520px, 94vw);
}

.selection-menu {
  position: fixed;
  z-index: 60;
  min-width: 220px;
  max-width: min(320px, calc(100vw - 32px));
  border-radius: 14px;
  box-shadow: 0 10px 30px rgba(0, 0, 0, 0.18);
  border: 1px solid rgba(0, 0, 0, 0.06);
  overflow: hidden;
}

.selection-menu-text {
  padding: 12px 14px 8px;
  font-size: 13px;
  line-height: 1.5;
  opacity: 0.72;
  word-break: break-all;
}

.selection-menu-actions {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
  padding: 0 12px 12px;
}

.selection-menu-actions button {
  border: 1px solid color-mix(in srgb, var(--color-primary) 34%, transparent);
  border-radius: 10px;
  padding: 10px 12px;
  /* 划词菜单挂在 .reader-view 内, 文字的 color 来自 chromeTheme.fontColor
   * (见模板 :style), 所以 currentColor 取到的就是阅读主题文字色。 */
  background: color-mix(in srgb, var(--color-primary) 14%, transparent);
  color: currentColor;
  font-size: 13px;
  cursor: pointer;
}

.selection-menu-actions button:hover {
  background: color-mix(in srgb, var(--color-primary) 20%, transparent);
}

.selection-menu-actions button:first-child {
  grid-column: 1 / -1;
}

.reader-context-menu {
  position: fixed;
  z-index: 80;
  width: 190px;
  display: grid;
  padding: 6px;
  border: 1px solid color-mix(in srgb, currentColor 12%, transparent);
  border-radius: 10px;
  box-shadow: 0 14px 32px rgba(0, 0, 0, 0.2);
  backdrop-filter: blur(18px) saturate(120%);
}

.reader-context-menu button {
  min-height: 36px;
  padding: 0 10px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: inherit;
  text-align: left;
  font-size: 13px;
}

.reader-context-menu button:hover:not(:disabled) {
  background: color-mix(in srgb, currentColor 10%, transparent);
}

.reader-context-menu button:disabled {
  opacity: 0.38;
}

.reader-replace-overlay {
  position: fixed;
  inset: 0;
  z-index: 90;
  display: grid;
  place-items: center;
  padding: 20px;
  background: rgba(0, 0, 0, 0.42);
  backdrop-filter: blur(4px);
}

.reader-replace-dialog {
  width: min(420px, 100%);
  box-sizing: border-box;
  display: grid;
  gap: 14px;
  padding: 20px;
  border: 1px solid color-mix(in srgb, currentColor 14%, transparent);
  border-radius: 14px;
  background: inherit;
  box-shadow: 0 18px 48px rgba(0, 0, 0, 0.28);
}

.reader-replace-dialog h3 {
  margin: 0;
  font-size: 16px;
  font-weight: 600;
}

.reader-replace-field {
  display: grid;
  gap: 7px;
}

.reader-replace-field > span,
.reader-replace-check {
  font-size: 13px;
}

.reader-replace-field textarea {
  width: 100%;
  box-sizing: border-box;
  resize: vertical;
  padding: 9px 10px;
  border: 1px solid color-mix(in srgb, currentColor 20%, transparent);
  border-radius: 8px;
  background: color-mix(in srgb, currentColor 6%, transparent);
  color: inherit;
  font: inherit;
  line-height: 1.6;
}

.reader-replace-field textarea:focus {
  outline: none;
  border-color: var(--color-primary);
}

.reader-replace-check {
  display: flex;
  align-items: center;
  gap: 8px;
}

.reader-replace-scopes,
.reader-replace-actions {
  display: flex;
  gap: 8px;
}

.reader-replace-scopes button,
.reader-replace-actions button {
  padding: 9px 12px;
  border: 1px solid color-mix(in srgb, currentColor 18%, transparent);
  border-radius: 8px;
  background: transparent;
  color: inherit;
  font: inherit;
  font-size: 13px;
  cursor: pointer;
}

.reader-replace-scopes button {
  flex: 1;
}

.reader-replace-scopes button.active {
  border-color: var(--color-primary);
  background: color-mix(in srgb, var(--color-primary) 16%, transparent);
}

.reader-replace-actions {
  justify-content: flex-end;
  margin-top: 2px;
}

.reader-replace-actions .primary {
  border-color: var(--color-primary);
  background: color-mix(in srgb, var(--color-primary) 18%, transparent);
}

.reader-replace-actions button:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

:deep(.search-highlight) {
  background: yellow;
  color: black;
  border-radius: 2px;
}

/* 书源图片气泡: 剥离 `,{json}` 后可点击的段评图标 */
:deep(img.source-clickable) {
  cursor: pointer;
}

:deep(img.source-inline-bubble) {
  display: inline-block;
  height: 1.15em;
  width: auto;
  vertical-align: -0.2em;
  margin: 0 0.15em;
}

:deep(.search-highlight.current-match) {
  background: orange;
}

@media (max-width: 768px) {
  .auto-reading-status {
    right: calc(10px + var(--safe-area-right));
    bottom: calc(8px + var(--safe-area-bottom));
    max-width: calc(100% - 20px);
  }

  .auto-reading-status.controls-open {
    bottom: calc(68px + var(--safe-area-bottom));
  }

  .reader-scroll-container.horizontal-page-mode {
    scroll-behavior: auto;
  }

  .chapter-content {
    padding: 24px 20px 8px;
    min-height: auto;
    height: auto;
  }

  .continuous-reading {
    padding: 16px 0 8px;
  }

  .continuous-chapter {
    padding-top: 20px;
    padding-bottom: 8px;
  }

  .chapter-title {
    margin-bottom: 0.9em;
  }

  .chapter-footer {
    margin-top: 12px;
    padding-bottom: 0;
  }

  .reader-drawer {
    top: calc(var(--titlebar-height, 30px) + var(--safe-area-top));
    bottom: var(--safe-area-bottom);
    width: min(340px, 85vw);
    padding-top: 0;
    padding-bottom: var(--safe-area-bottom);
    box-sizing: border-box;
  }
}

/* Transitions */
.fade-enter-active, .fade-leave-active { transition: opacity 0.3s; }
.fade-enter-from, .fade-leave-to { opacity: 0; }

.auto-reading-status-enter-active,
.auto-reading-status-leave-active {
  transition: opacity 0.2s ease, transform 0.2s ease;
}

.auto-reading-status-enter-from,
.auto-reading-status-leave-to {
  opacity: 0;
  transform: translateY(-6px);
}

.slide-left-enter-active, .slide-left-leave-active { transition: transform 0.35s cubic-bezier(0.2, 0.8, 0.2, 1); }
.slide-left-enter-from, .slide-left-leave-to { transform: translateX(-100%); }

.fade-slide-right-enter-active, .fade-slide-right-leave-active { transition: all 0.3s ease; }
.fade-slide-right-enter-from, .fade-slide-right-leave-to { transform: translateX(-20px); opacity: 0; }

.fade-slide-left-enter-active, .fade-slide-left-leave-active { transition: all 0.3s ease; }
.fade-slide-left-enter-from, .fade-slide-left-leave-to { transform: translateX(20px); opacity: 0; }
</style>
