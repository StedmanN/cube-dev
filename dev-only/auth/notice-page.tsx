import NoticeDialog from "@/components/notice-dialog";
import { devAcceptNotice, devDeclineNotice } from "./actions";

export default function DevNoticePage({ status }: { status?: string }) {
  return <NoticeDialog status={status} acceptAction={devAcceptNotice} declineAction={devDeclineNotice} />;
}
