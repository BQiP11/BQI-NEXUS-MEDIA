import { ShieldCheck, Radio, Film, BarChart3 } from 'lucide-react';

interface SignedOutGateProps {
  onSignIn: () => void;
  isSigningIn: boolean;
  notice: string | null;
}

export function SignedOutGate({ onSignIn, isSigningIn, notice }: SignedOutGateProps) {
  return (
    <div className="min-h-screen bg-[#050811] text-slate-100 flex flex-col justify-between relative overflow-hidden">
      {/* Subtle radial spatial atmosphere */}
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0"
        style={{
          background:
            'radial-gradient(circle at 25% 20%, rgba(6, 182, 212, 0.14), transparent 48%), radial-gradient(circle at 78% 72%, rgba(139, 92, 246, 0.12), transparent 50%)',
        }}
      />

      <header className="relative z-10 flex items-center justify-between gap-8 px-6 md:px-10 py-5 border-b border-white/10">
        <span className="font-display text-lg font-bold tracking-tight text-white whitespace-nowrap shrink-0">
          BQI NEXUS MEDIA
        </span>
        <span className="text-xs text-slate-400 whitespace-nowrap shrink-0">
          Hệ Thống Truyền Thông AI Tự Hành
        </span>
      </header>

      <main className="relative z-10 flex-1 flex items-center justify-center px-6 py-12">
        <div className="max-w-4xl w-full grid grid-cols-1 lg:grid-cols-12 gap-8 items-stretch">
          <div className="lg:col-span-7 flex flex-col justify-center space-y-6">
            <div className="space-y-3">
              <p className="text-xs font-medium tracking-wider text-cyan-400">
                Hệ Điều Hành Truyền Thông Không Gian 3D
              </p>
              <h1 className="font-display text-3xl md:text-4xl font-bold text-white leading-tight [text-wrap:balance]">
                Trung tâm Điều hành Truyền thông AI Tự hành
              </h1>
              <p className="text-sm md:text-base text-slate-300 leading-relaxed max-w-xl">
                Kết nối tài khoản Google để kích hoạt không gian làm việc bền vững, vận hành dây chuyền nghiên cứu xu hướng Douyin, sản xuất song song Video Dài (16:9) & Shorts (9:16), kiểm định FFprobe và xuất bản tự động lên kênh YouTube của bạn.
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2">
              <div className="nexus-surface rounded-xl p-4 space-y-1.5">
                <div className="flex items-center gap-2 text-cyan-400 text-sm font-medium">
                  <Radio className="w-4 h-4 shrink-0" />
                  <span>Phân tích Xu hướng Douyin</span>
                </div>
                <p className="text-xs text-slate-400 leading-relaxed">
                  Chấm điểm tốc độ tăng trưởng 7 ngày và ghi nhớ tập mới cho các series nhiều phần.
                </p>
              </div>
              <div className="nexus-surface rounded-xl p-4 space-y-1.5">
                <div className="flex items-center gap-2 text-violet-400 text-sm font-medium">
                  <Film className="w-4 h-4 shrink-0" />
                  <span>Sản xuất Song song 16:9 &amp; 9:16</span>
                </div>
                <p className="text-xs text-slate-400 leading-relaxed">
                  Loại bỏ 100% âm thanh gốc, tạo thuyết minh tiếng Việt và xuất bản sạch không phụ đề.
                </p>
              </div>
              <div className="nexus-surface rounded-xl p-4 space-y-1.5">
                <div className="flex items-center gap-2 text-emerald-400 text-sm font-medium">
                  <ShieldCheck className="w-4 h-4 shrink-0" />
                  <span>Tự hành 1 Chạm &amp; Kiểm định 5 Tầng</span>
                </div>
                <p className="text-xs text-slate-400 leading-relaxed">
                  Chấp nhận nguồn Douyin thật, phân chia nội dung theo từng nhóm và kiểm định bằng FFprobe.
                </p>
              </div>
              <div className="nexus-surface rounded-xl p-4 space-y-1.5">
                <div className="flex items-center gap-2 text-sky-400 text-sm font-medium">
                  <BarChart3 className="w-4 h-4 shrink-0" />
                  <span>Xuất bản &amp; Thống kê YouTube</span>
                </div>
                <p className="text-xs text-slate-400 leading-relaxed">
                  Đăng tải theo lịch trình hàng ngày và đồng bộ số liệu hiệu suất thực từ YouTube API.
                </p>
              </div>
            </div>
          </div>

          <div className="lg:col-span-5 flex flex-col justify-center">
            <div className="nexus-surface-elevated rounded-2xl p-6 md:p-8 space-y-6">
              <div className="space-y-2">
                <h2 className="font-display text-xl font-semibold text-white">
                  Xác thực & Cấp quyền Kênh
                </h2>
                <p className="text-xs text-slate-400 leading-relaxed">
                  Đăng nhập bằng Google để mở khóa quyền lưu trữ Firestore và kết nối YouTube Data API v3 / YouTube Analytics với sự cho phép của bạn.
                </p>
              </div>

              {notice && (
                <div className="text-xs text-amber-300 bg-amber-500/10 border border-amber-500/30 rounded-lg p-3">
                  {notice}
                </div>
              )}

              <button
                type="button"
                onClick={onSignIn}
                disabled={isSigningIn}
                className="gsi-material-button w-full disabled:opacity-60"
              >
                <div className="gsi-material-button-content-wrapper">
                  <div className="gsi-material-button-icon">
                    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48">
                      <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
                      <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
                      <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
                      <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
                    </svg>
                  </div>
                  <span>{isSigningIn ? 'Đang kết nối...' : 'Đăng nhập bằng Google'}</span>
                </div>
              </button>

              <p className="text-[11px] text-slate-500 leading-relaxed">
                Phiên truy cập YouTube được giữ an toàn trong bộ nhớ phiên làm việc và có thể làm mới hoặc thu hồi bất cứ lúc nào.
              </p>
            </div>
          </div>
        </div>
      </main>

      <footer className="relative z-10 px-6 md:px-10 py-4 border-t border-white/10 text-xs text-slate-500 flex items-center justify-between">
        <span>BQI NEXUS MEDIA</span>
        <span>Vận hành Truyền thông AI Khép kín</span>
      </footer>
    </div>
  );
}
