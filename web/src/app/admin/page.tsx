import type { Metadata } from "next";
import { ArrowLeft } from "lucide-react";
import { LinkButton } from "@/components/ds";
import { Review } from "../add/review";

export const metadata: Metadata = {
  title: "점심맛집 · 관리자 검토",
  robots: { index: false, follow: false },
};
const base = process.env.NEXT_PUBLIC_BASE_PATH ?? "";

export default function AdminPage() {
  return <main className="mx-auto flex w-full max-w-content flex-col gap-stack-xl px-inline-lg py-stack-xl sm:px-inline-xxl">
    <nav className="flex flex-wrap items-center justify-between gap-group-sm" aria-label="관리자 메뉴">
      <LinkButton target="_self" href={base + "/"} variant="ghost">
        <ArrowLeft aria-hidden className="size-size-icon-sm" /> 맛집 목록
      </LinkButton>
      <LinkButton target="_self" href={base + "/add/#review"}>승인 관리</LinkButton>
    </nav>
    <Review report />
  </main>;
}
