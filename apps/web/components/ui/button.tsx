/**
 * Button — primitive theo khuôn shadcn (cva + cn), nhưng variant đã đổ về TOKEN
 * HƯNG NGHIỆP, không dùng bảng màu demo của shadcn.
 *
 * Panda chốt 07/09: "đừng để shadcn quyết định look của app". shadcn không phải
 * thư viện cài vào — nó copy code vào repo mình, nên bản demo sẽ TRỞ THÀNH diện
 * mạo app nếu không ai sửa. Bước sửa đó nằm ở đây.
 *
 * ⚠️ MÀN HÌNH KHÔNG ĐƯỢC TỰ CHỌN MÀU NÚT. Không `className="bg-[#0F5F66]"`,
 * không `className="bg-teal-700"`. Cần diện mạo mới ⇒ thêm variant Ở ĐÂY.
 * (`DESIGN-SYSTEM.md §4.2`, và là BB-1 áp cho component.)
 */
import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";

// KHÔNG export: không màn nào cần tự dựng class nút — cần diện mạo mới thì
// thêm variant ở đây (§4.2). Export ra là mở đường cho việc lách luật đó,
// và check S-6 đã bắt đúng nó khi còn export mà không ai dùng.
const buttonVariants = cva(
  // Trạng thái tắt (DESIGN-TOKENS §5, ui-patterns §3b) KHÔNG làm mờ nút: màu tắt nằm ở `compoundVariants` bên dưới,
  // thay hẳn màu bật theo từng `variant`, nên nút tắt không còn lớp hover/active nào của nút bật.
  // Chiều cao do `variant` quyết (Figma `Button` 63:15, mọi cỡ màn): primary/danger 52px, secondary/ghost/google 48px —
  // đều ≥ 44px vùng chạm (DESIGN-TOKENS §5). `size` chỉ quyết padding ngang và độ rộng. Focus theo :focus-visible toàn cục (DESIGN-TOKENS §5).
  //
  // Chuyển động — liệt kê property TƯỜNG MINH, không dùng `transition-colors`:
  // `transition-colors` của Tailwind 4 chỉ gồm màu, KHÔNG có `scale` lẫn `filter`,
  // nên `active:scale-[0.98]` (DESIGN-TOKENS §5, Active) và `hover:brightness-95` (DESIGN-TOKENS §5, Hover) từng nhảy
  // thẳng — đo trong CSS đã build 2026-09-10. Tailwind 4 sinh `scale-*` ra property
  // `scale`, không phải `transform`, nên phải ghi `scale`.
  // Đường cong là `--motion-easing-standard` (§1), không phải ease mặc định của Tailwind.
  "inline-flex items-center justify-center gap-2 rounded-[var(--radius)] kieu-label " +
    "transition-[color,background-color,border-color,filter,scale] " +
    "duration-[var(--motion-duration-fast)] ease-standard " +
    "disabled:cursor-not-allowed disabled:pointer-events-none aria-disabled:cursor-not-allowed " +
    "[&_svg]:size-4 [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        primary: "min-h-[var(--hnca-control-lg)]",
        secondary: "min-h-[var(--hnca-control-md)]",
        ghost: "min-h-[var(--hnca-control-md)]",
        danger: "min-h-[var(--hnca-control-lg)]",
        // Kiểu sáng của "Sign in with Google": nền trắng, viền trong 1px, logo bên trái cách chữ 12px.
        google: "min-h-[var(--hnca-control-md)] gap-3 border [&_svg]:size-5",
      },
      // `true` khi nút đang tắt mà KHÔNG phải đang gửi (`loading` vẫn mang màu bật, Figma Button 63:15 Primary/Loading).
      tat: { true: "", false: "active:scale-[0.98]" },
      size: {
        lg: "px-5 w-full",
        md: "px-4",
        sm: "px-3",
      },
    },
    compoundVariants: [
      { variant: "primary", tat: false, class: "bg-primary text-primary-foreground hover:bg-primary-ink" },
      { variant: "secondary", tat: false, class: "bg-secondary text-secondary-foreground hover:bg-accent" },
      { variant: "ghost", tat: false, class: "bg-transparent text-primary hover:bg-accent" },
      { variant: "danger", tat: false, class: "bg-destructive text-destructive-foreground hover:brightness-95" },
      { variant: "google", tat: false, class: "border-google-stroke bg-google-surface text-google-ink hover:brightness-95" },
      // Tắt: nền + chữ/icon tắt; nút có viền thêm viền tắt (Figma Secondary/Disabled 63:9); ghost chỉ đổi màu chữ (63:13).
      { variant: ["primary", "danger"], tat: true, class: "bg-surface-disabled text-text-on-disabled" },
      { variant: ["secondary", "google"], tat: true, class: "border border-border-disabled bg-surface-disabled text-text-on-disabled" },
      { variant: "ghost", tat: true, class: "bg-transparent text-text-on-disabled" },
      // Logo Google nhiều màu không đổi được theo chữ: tắt thì chỉ logo đứng một mình mới được mờ (`opacity/disabled`).
      { variant: "google", tat: true, class: "[&_svg]:opacity-[var(--opacity-disabled)]" },
    ],
    defaultVariants: { variant: "primary", size: "md", tat: false },
  },
);

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    Omit<VariantProps<typeof buttonVariants>, "tat"> {
  /**
   * Đang gửi. `true` ⇒ nút bị `disabled` + `aria-busy`, hiện icon quay. Không truyền (`undefined`)
   * thì nút giữ nguyên cấu trúc cũ, không bọc thêm phần tử nào.
   */
  loading?: boolean;
  /** Chữ hiện trong lúc `loading`. Bỏ trống thì giữ nhãn cũ. */
  loadingText?: string;
}

/**
 * Nút khi `loading` được truyền: lớp nhãn thường và lớp "đang gửi" xếp chồng trong cùng một ô lưới, lớp
 * không dùng ẩn bằng `invisible` + `aria-hidden` nhưng vẫn chiếm chỗ. Có `loadingText` thì cả hai lớp luôn
 * có mặt, nên chiều rộng nút là một giá trị cố định và không đổi khi chuyển sang đang gửi. Không có
 * `loadingText` thì lớp "đang gửi" (icon + nhãn cũ) chỉ có mặt lúc đang gửi.
 */
function LoadingContent({ loading, loadingText, children }: { loading: boolean; loadingText?: string; children: React.ReactNode }) {
  return (
    <span className="inline-grid items-center justify-items-center [&>*]:col-start-1 [&>*]:row-start-1">
      <span className={cn("inline-flex items-center justify-center gap-2", loading && "invisible")} aria-hidden={loading || undefined}>
        {children}
      </span>
      {loading || loadingText !== undefined ? (
        <span className={cn("inline-flex items-center justify-center gap-2", !loading && "invisible")} aria-hidden={!loading || undefined}>
          <Loader2 aria-hidden="true" className={cn(loading && "animate-spin")} />
          {loadingText ?? children}
        </span>
      ) : null}
    </span>
  );
}

/**
 * `aria-disabled="true"` là nút tắt nhưng vẫn nhận focus (để đọc được lý do): nhìn như nút `disabled`, bấm KHÔNG làm gì
 * (không gọi `onClick`, không gửi form). `disabled` thật thì trình duyệt tự chặn.
 */
export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, type = "button", loading, loadingText, disabled, children, onClick, ...props }, ref) => {
    const ariaTat = props["aria-disabled"] === true || props["aria-disabled"] === "true";
    const tat = (disabled === true || ariaTat) && loading !== true;
    return (
      <button
        ref={ref}
        type={type}
        disabled={disabled || loading === true}
        aria-busy={loading === true ? true : undefined}
        className={cn(buttonVariants({ variant, size, tat }), className)}
        onClick={
          ariaTat
            ? (e) => {
                e.preventDefault();
              }
            : onClick
        }
        {...props}
      >
        {loading === undefined ? (
          children
        ) : (
          <LoadingContent loading={loading} loadingText={loadingText}>
            {children}
          </LoadingContent>
        )}
      </button>
    );
  },
);
Button.displayName = "Button";

/**
 * Nút-dạng-link. Dùng khi ĐI ĐÂU ĐÓ; `Button` dùng khi LÀM GÌ ĐÓ.
 *
 * KHÔNG có biến thể "disabled" cho component này — thẻ `<a>` không có thuộc
 * tính `disabled`, làm mờ bằng CSS thì vẫn bấm được, vẫn focus được, vẫn điều
 * hướng được (DESIGN-TOKENS §5 luật 2). Chỗ nào cần trạng thái tắt thì dùng
 * `<Button disabled>` kèm lời giải thích.
 */
export interface ButtonLinkProps
  extends React.AnchorHTMLAttributes<HTMLAnchorElement>,
    Omit<VariantProps<typeof buttonVariants>, "tat"> {}

export const ButtonLink = React.forwardRef<HTMLAnchorElement, ButtonLinkProps>(
  ({ className, variant, size, children, ...props }, ref) => (
    <a ref={ref} className={cn(buttonVariants({ variant, size }), "no-underline", className)} {...props}>
      {children}
    </a>
  ),
);
ButtonLink.displayName = "ButtonLink";
