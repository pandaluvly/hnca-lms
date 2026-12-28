export function BrandMark({ size = 28 }: { size?: number }) {
  return (
    <img
      className="shrink-0 object-contain"
      src="/brand/icon-mau.svg"
      alt="Hưng Nghiệp Cùng AI"
      height={size}
      style={{ height: size, width: "auto" }}
    />
  );
}
