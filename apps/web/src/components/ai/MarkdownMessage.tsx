import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react'

/**
 * MarkdownMessage — 轻量 Markdown 渲染（零 innerHTML）
 *
 * 支持：标题、段落、列表、表格、引用、代码块、行内代码、链接、加粗、Mermaid 图表。
 * Mermaid 采用动态 import，仅当消息里出现 ```mermaid 时才加载对应 chunk。
 */

const INLINE_TOKEN = /(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\([^)]+\))/g

function renderInline(text: string): ReactNode {
  const parts = text.split(INLINE_TOKEN)
  return parts.map((part, index) => {
    if (!part) return null
    if (part.startsWith('**') && part.endsWith('**')) {
      return (
        <strong key={index} className="font-semibold text-(--text-primary)">
          {part.slice(2, -2)}
        </strong>
      )
    }
    if (part.startsWith('`') && part.endsWith('`')) {
      return (
        <code key={index} className="px-1 py-0.5 rounded bg-orbit-surface3 text-xs text-status-brand font-medium">
          {part.slice(1, -1)}
        </code>
      )
    }
    const link = part.match(/^\[([^\]]+)\]\(([^)]+)\)$/)
    if (link) {
      return (
        <a
          key={index}
          href={link[2]}
          target="_blank"
          rel="noreferrer"
          className="text-status-brand underline underline-offset-2 hover:text-orbit-primary"
        >
          {link[1]}
        </a>
      )
    }
    return <span key={index}>{part}</span>
  })
}

function MermaidBlock({ code }: { code: string }) {
  const rawId = useId()
  const hostRef = useRef<HTMLDivElement>(null)
  const [error, setError] = useState<string | null>(null)
  const [isDark, setIsDark] = useState(() =>
    typeof document !== 'undefined' && document.documentElement.classList.contains('dark'),
  )

  useEffect(() => {
    const sync = () => setIsDark(document.documentElement.classList.contains('dark'))
    window.addEventListener('orbit-theme-change', sync)
    return () => window.removeEventListener('orbit-theme-change', sync)
  }, [])

  useEffect(() => {
    let cancelled = false
    const id = `mermaid-${rawId.replace(/[^a-zA-Z0-9_-]/g, '')}`

    import('mermaid')
      .then(async ({ default: mermaid }) => {
        mermaid.initialize({
          startOnLoad: false,
          securityLevel: 'strict',
          theme: 'base',
          themeVariables: isDark
            ? {
                primaryColor: '#F42902',
                primaryTextColor: '#F5F5F1',
                primaryBorderColor: '#FF5A33',
                lineColor: '#A3A39E',
                secondaryColor: '#1D1D1B',
                tertiaryColor: '#161615',
                background: '#161615',
                mainBkg: '#1D1D1B',
                nodeBorder: '#3D3D38',
                textColor: '#F5F5F1',
                fontFamily: 'inherit',
              }
            : {
                primaryColor: '#F42902',
                primaryTextColor: '#141414',
                primaryBorderColor: '#F42902',
                lineColor: '#6b7280',
                secondaryColor: '#83FD80',
                tertiaryColor: '#f7f7f7',
                fontFamily: 'inherit',
              },
        })
        const { svg } = await mermaid.render(id, code)
        if (!cancelled && hostRef.current) hostRef.current.innerHTML = svg
      })
      .catch((err: unknown) => {
        if (!cancelled) setError((err as Error)?.message || 'Mermaid 渲染失败')
      })

    return () => {
      cancelled = true
    }
  }, [code, rawId, isDark])

  if (error) {
    return (
      <div className="my-2 rounded-lg border border-orbit-border bg-orbit-surface2 p-3">
        <p className="text-[11px] text-(--text-muted) mb-1">Mermaid 渲染失败，已回退代码：</p>
        <pre className="text-xs overflow-x-auto text-(--text-secondary)">{code}</pre>
      </div>
    )
  }

  return <div ref={hostRef} className="my-3 overflow-x-auto rounded-lg border border-orbit-border bg-orbit-surface p-3" />
}

interface Block {
  type: 'heading' | 'paragraph' | 'list' | 'ordered' | 'table' | 'quote' | 'code' | 'mermaid' | 'spacer'
  level?: number
  text?: string
  rows?: string[][]
  lang?: string
  items?: string[]
}

function parseBlocks(content: string): Block[] {
  const lines = String(content || '').split('\n')
  const blocks: Block[] = []
  let i = 0

  while (i < lines.length) {
    const line = lines[i]

    // 代码块 / Mermaid
    if (line.trimStart().startsWith('```')) {
      const lang = line.trim().slice(3).trim().toLowerCase()
      const body: string[] = []
      i += 1
      while (i < lines.length && !lines[i].trimStart().startsWith('```')) {
        body.push(lines[i])
        i += 1
      }
      i += 1
      blocks.push({ type: lang === 'mermaid' ? 'mermaid' : 'code', lang, text: body.join('\n') })
      continue
    }

    // 表格
    if (line.startsWith('|') && line.includes('|')) {
      const rows: string[][] = []
      while (i < lines.length && lines[i].startsWith('|')) {
        if (!lines[i].match(/^\|[-| :]+\|$/)) {
          rows.push(lines[i].split('|').filter(Boolean).map((cell) => cell.trim()))
        }
        i += 1
      }
      blocks.push({ type: 'table', rows })
      continue
    }

    // 标题
    const heading = line.match(/^(#{1,6})\s+(.*)$/)
    if (heading) {
      blocks.push({ type: 'heading', level: heading[1].length, text: heading[2] })
      i += 1
      continue
    }

    // 引用
    if (line.startsWith('>')) {
      const quoted: string[] = []
      while (i < lines.length && lines[i].startsWith('>')) {
        quoted.push(lines[i].replace(/^>\s?/, ''))
        i += 1
      }
      blocks.push({ type: 'quote', text: quoted.join('\n') })
      continue
    }

    // 无序列表
    if (/^[-*]\s+/.test(line)) {
      const items: string[] = []
      while (i < lines.length && /^[-*]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^[-*]\s+/, ''))
        i += 1
      }
      blocks.push({ type: 'list', items })
      continue
    }

    // 有序列表
    if (/^\d+\.\s+/.test(line)) {
      const items: string[] = []
      while (i < lines.length && /^\d+\.\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\d+\.\s+/, ''))
        i += 1
      }
      blocks.push({ type: 'ordered', items })
      continue
    }

    if (line.trim() === '') {
      blocks.push({ type: 'spacer' })
      i += 1
      continue
    }

    blocks.push({ type: 'paragraph', text: line })
    i += 1
  }

  return blocks
}

export function MarkdownMessage({ content }: { content: string }) {
  const blocks = useMemo(() => parseBlocks(content), [content])

  return (
    <div className="text-sm space-y-0.5">
      {blocks.map((block, index) => {
        switch (block.type) {
          case 'heading': {
            const level = block.level || 3
            const cls =
              level <= 2
                ? 'text-base font-semibold text-(--text-primary) mt-3 mb-1'
                : level === 3
                  ? 'text-sm font-semibold text-(--text-primary) mt-3 mb-1'
                  : 'text-[13px] font-semibold text-(--text-secondary) mt-2 mb-1'
            return <p key={index} className={cls}>{renderInline(block.text || '')}</p>
          }
          case 'list':
            return (
              <ul key={index} className="space-y-1">
                {block.items?.map((item, j) => (
                  <li key={j} className="ml-4 text-(--text-secondary) list-disc marker:text-orbit-primary">
                    {renderInline(item)}
                  </li>
                ))}
              </ul>
            )
          case 'ordered':
            return (
              <ol key={index} className="space-y-1">
                {block.items?.map((item, j) => (
                  <li key={j} className="ml-5 text-(--text-secondary) list-decimal marker:text-orbit-primary">
                    {renderInline(item)}
                  </li>
                ))}
              </ol>
            )
          case 'table': {
            const rows = block.rows || []
            return (
              <div key={index} className="overflow-x-auto my-2 rounded-lg border border-orbit-border">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b border-orbit-border bg-orbit-surface2">
                      {rows[0]?.map((cell, j) => (
                        <th key={j} className="px-3 py-2 text-left font-semibold text-(--text-secondary)">
                          {cell}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {rows.slice(1).map((row, j) => (
                      <tr key={j} className="border-b border-orbit-border last:border-0 hover:bg-(--hover-bg3)">
                        {row.map((cell, k) => (
                          <td key={k} className="px-3 py-2 text-(--text-muted)">{renderInline(cell)}</td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )
          }
          case 'quote':
            return (
              <blockquote
                key={index}
                className="my-2 border-l-2 border-orbit-primary/60 bg-orbit-primary/5 px-3 py-2 rounded-r-lg text-[13px] text-(--text-muted) whitespace-pre-line"
              >
                {renderInline(block.text || '')}
              </blockquote>
            )
          case 'mermaid':
            return <MermaidBlock key={index} code={block.text || ''} />
          case 'code':
            return (
              <pre
                key={index}
                className="my-2 overflow-x-auto rounded-lg border border-orbit-border bg-orbit-surface2 p-3 text-xs text-(--text-secondary)"
              >
                <code>{block.text}</code>
              </pre>
            )
          case 'spacer':
            return <div key={index} className="h-1" />
          default:
            return (
              <p key={index} className="text-(--text-secondary) leading-relaxed">
                {renderInline(block.text || '')}
              </p>
            )
        }
      })}
    </div>
  )
}
