import React from 'react'

interface Props {
  children: React.ReactNode
}

interface State {
  hasError: boolean
  error: Error | null
}

export class ErrorBoundary extends React.Component<Props, State> {
  constructor(props: Props) {
    super(props)
    this.state = { hasError: false, error: null }
  }

  static getDerivedStateFromError(error: Error): State {
    return { hasError: true, error }
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    console.error('ErrorBoundary caught:', error, info)
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="flex-1 p-6 flex items-center justify-center">
          <div className="max-w-md text-center space-y-3">
            <h2 className="text-lg font-semibold text-status-danger mb-2">页面渲染错误</h2>
            <pre className="text-xs text-[var(--text-muted)] bg-orbit-surface2 p-4 rounded-lg text-left overflow-auto max-h-48">
              {this.state.error?.message}
              {'\n\n'}
              {this.state.error?.stack}
            </pre>
            <div className="flex justify-center gap-2 pt-1">
              <button
                type="button"
                onClick={() => this.setState({ hasError: false, error: null })}
                className="px-3 py-1.5 rounded-lg border border-orbit-border bg-orbit-surface text-xs text-[var(--text-primary)] hover:bg-orbit-surface2"
              >
                重试渲染
              </button>
              <button
                type="button"
                onClick={() => window.location.reload()}
                className="px-3 py-1.5 rounded-lg bg-orbit-primary text-white text-xs font-medium"
              >
                刷新页面
              </button>
            </div>
          </div>
        </div>
      )
    }
    return this.props.children
  }
}