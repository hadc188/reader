<template>
  <div
    class="book-cover"
    :class="`variant-${variant}`"
    :style="themeStyle"
  >
    <!-- 没有封面 / 封面失效时的兜底：只显示书名 + 作者。
         不做仿制封面，想用图片的用户可在书籍详情里自行设置。 -->
    <div v-if="!imageLoaded" class="cover-placeholder" aria-hidden="true">
      <span class="cover-name">{{ displayName }}</span>
      <span v-if="showAuthorText" class="cover-author">{{ authorText }}</span>
    </div>

    <img
      v-if="src && !imageFailed"
      :src="src"
      alt=""
      class="cover-image"
      loading="lazy"
      decoding="async"
      @load="imageLoaded = true"
      @error="imageFailed = true"
    >
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { getCoverUrl } from '../api/bookshelf'

type CoverVariant = 'card' | 'list' | 'detail' | 'large' | 'mini'

const props = withDefaults(defineProps<{
  name?: string
  author?: string
  /** 书源自带的封面地址（原始值，不需要先转 reader 协议）。 */
  coverUrl?: string
  /** 书籍所属书源的 `origin`，加密封面靠它反查 `coverDecodeJs`。 */
  origin?: string
  variant?: CoverVariant
  showAuthor?: boolean
  /** 阅读页自带主题：传入底色，避免阅读主题是暗夜时兜底还是浅色块。 */
  paper?: string
  /** 阅读页自带主题：传入文字色。 */
  ink?: string
}>(), {
  variant: 'card',
  showAuthor: true,
})

const displayName = computed(() => (props.name ?? '').trim() || '未命名')
const authorText = computed(() => (props.author ?? '').trim())
const showAuthorText = computed(() => props.showAuthor && Boolean(authorText.value))

const src = computed(() => (props.coverUrl ? getCoverUrl(props.coverUrl, props.origin) : ''))

/** 换书/换封面时必须把上一张的状态清掉，否则新封面会继承旧的失败标记。 */
const imageFailed = ref(false)
const imageLoaded = ref(false)
watch(src, () => {
  imageFailed.value = false
  imageLoaded.value = false
})

/** 阅读页传进来的主题色用 CSS 变量覆盖默认配色。 */
const themeStyle = computed<Record<string, string>>(() => {
  const style: Record<string, string> = {}
  if (props.paper) {
    style['--cover-base'] = props.paper
    style['--cover-placeholder-to'] = props.paper
    style['--cover-placeholder-from'] = props.ink
      ? `color-mix(in srgb, ${props.ink} 10%, ${props.paper})`
      : `color-mix(in srgb, #000 6%, ${props.paper})`
  }
  if (props.ink) {
    style['--cover-name-color'] = props.ink
    style['--cover-author-color'] = `color-mix(in srgb, ${props.ink} 56%, transparent)`
  }
  return style
})
</script>

<style scoped>
.book-cover {
  position: relative;
  width: 100%;
  height: 100%;
  overflow: hidden;
  isolation: isolate;
  /* 让字号跟着封面格子缩放：同一套样式要服务 30×40 到 120×160。 */
  container-type: size;
  --cover-placeholder-from: rgba(var(--color-primary-rgb), 0.12);
  --cover-placeholder-to: var(--color-bg-sunken);
  --cover-name-color: var(--color-primary);
  --cover-author-color: var(--color-text-tertiary);
  background: var(--cover-base, var(--color-bg-sunken));
}

:global([data-theme='dark']) .book-cover {
  --cover-placeholder-from: rgba(var(--color-primary-rgb), 0.1);
  --cover-placeholder-to: var(--color-bg-sunken);
}

.cover-placeholder {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 0.35em;
  padding: 9% 8%;
  background:
    linear-gradient(160deg, var(--cover-placeholder-from), transparent 70%),
    var(--cover-placeholder-to);
  text-align: center;
}

.variant-list .cover-placeholder,
.variant-mini .cover-placeholder {
  gap: 0.2em;
  padding: 7% 6%;
}

.cover-name {
  max-width: 100%;
  color: var(--cover-name-color);
  font-weight: 600;
  line-height: 1.25;
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 3;
  overflow: hidden;
  overflow-wrap: anywhere;
}

.cover-author {
  max-width: 100%;
  color: var(--cover-author-color);
  line-height: 1.2;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.variant-card .cover-name {
  font-size: max(11px, min(15cqw, 14px));
}

.variant-card .cover-author {
  font-size: max(9px, min(11cqw, 10px));
}

.variant-list .cover-name {
  font-size: max(9px, min(19cqw, 11px));
  -webkit-line-clamp: 2;
}

.variant-list .cover-author {
  font-size: max(8px, min(14cqw, 9px));
}

.variant-detail .cover-name {
  font-size: max(10px, min(19cqw, 12px));
  -webkit-line-clamp: 2;
}

.variant-detail .cover-author {
  font-size: max(9px, min(14cqw, 10px));
}

.variant-large .cover-name {
  font-size: max(16px, min(15cqw, 20px));
}

.variant-large .cover-author {
  font-size: max(11px, min(10cqw, 13px));
}

.variant-mini .cover-name {
  font-size: max(9px, min(21cqw, 10px));
  -webkit-line-clamp: 2;
}

.variant-mini .cover-author {
  font-size: max(7px, min(14cqw, 8px));
}

.cover-image {
  position: absolute;
  inset: 0;
  z-index: 1;
  width: 100%;
  height: 100%;
  object-fit: cover;
}
</style>
