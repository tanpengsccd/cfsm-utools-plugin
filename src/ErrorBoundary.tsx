import { Component, type ReactNode } from 'react';

export class ErrorBoundary extends Component<{ children: ReactNode }> {
  state = { details: '', status: '' };

  static getDerivedStateFromError(error: unknown) {
    const details = error instanceof Error ? error.stack || error.message : String(error);
    return { details: details || '未知错误' };
  }

  async copy() {
    try {
      if (!window.cfsmBridge?.copyText(this.state.details)) {
        await navigator.clipboard.writeText(this.state.details);
      }
      this.setState({ status: '已复制' });
    } catch {
      this.setState({ status: '复制失败，请手动选择上方错误信息。' });
    }
  }

  render() {
    const { details, status } = this.state;
    if (!details) return this.props.children;
    return (
      <div className="app">
        <section role="alert" className="empty welcome">
          <h2>CFSM 界面加载失败</h2>
          请重新打开插件。若问题持续，请复制错误信息并反馈。
          <pre>{details}</pre>
          <button className="primary" onClick={() => this.copy()}>复制错误信息</button>
          <p>{status}</p>
        </section>
      </div>
    );
  }
}
