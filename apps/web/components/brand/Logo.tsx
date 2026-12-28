import { BrandMark } from "./BrandMark";

export function Logo({ compactOnMobile = false }: { compactOnMobile?: boolean } = {}) {
  if (compactOnMobile) {
    return (
      <span className="inline-flex items-center">
        <span className="md:hidden">
          <BrandMark />
        </span>
        <img className="hidden h-9 w-auto md:block" src="/brand/ngang-mau.svg" alt="Hưng Nghiệp Cùng AI" />
      </span>
    );
  }

  return <img className="h-10 w-auto" src="/brand/ngang-mau.svg" alt="Hưng Nghiệp Cùng AI" />;
}
