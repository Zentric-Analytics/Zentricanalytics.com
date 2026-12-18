import Link from "next/link";
import { PageShell } from "@/components/PageShell";
import applicationStyles from "../apply/application.module.css";
import styles from "./portal/portal-layout.module.css";

export function CandidateTrackerFrame({ children }: { children: React.ReactNode }) {
  return (
    <div className={styles.shell} data-recruitment-layout="stage">
      <PageShell
        header={
          <header className={applicationStyles.masthead}>
            <div className={applicationStyles.mastheadInner}>
              <div className={applicationStyles.brandArea}>
                <Link href="/" className={applicationStyles.wordmark}>Zentric <span>Analytics</span></Link>
                <span className={applicationStyles.careersLabel}>Careers</span>
              </div>
              <Link href="/careers" className={applicationStyles.back}>← <span>Back to careers</span></Link>
            </div>
          </header>
        }
        footer={
          <footer className={applicationStyles.footer}>
            <span>Zentric Analytics</span>
            <span>Candidate application tracker</span>
          </footer>
        }
      >
        {children}
      </PageShell>
    </div>
  );
}
