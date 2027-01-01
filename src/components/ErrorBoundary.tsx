import React from 'react';

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
}

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, errorMessage: '' };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { hasError: true, errorMessage: error.message || 'Unexpected runtime error' };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    console.error('BQI NEXUS ErrorBoundary caught:', error, info);
  }

  render(): React.ReactNode {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen bg-[#050811] text-slate-100 flex items-center justify-center p-6">
          <div className="max-w-lg w-full nexus-surface rounded-xl p-6 space-y-4">
            <h2 className="text-xl font-semibold text-rose-400">
              Hệ thống phát hiện ngoại lệ thực thi
            </h2>
            <p className="text-sm text-slate-300 font-mono break-words bg-black/40 p-3 rounded-lg border border-white/10">
              {this.state.errorMessage}
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="px-4 py-2 text-sm font-medium bg-cyan-500 text-slate-950 rounded-lg hover:bg-cyan-400 transition-colors"
            >
              Khởi động lại Trung tâm Điều hành
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
