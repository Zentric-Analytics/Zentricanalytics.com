import Link from 'next/link';
import styles from '../apply/application.module.css';

export function CandidateHeader() {
  return (
    <header className={styles.masthead}>
      <div className={styles.mastheadInner}>
        <div className={styles.brandArea}>
          <Link href="/" className={styles.wordmark}>Zentric <span>Analytics</span></Link>
          <span className={styles.careersLabel}>Careers</span>
        </div>
        <Link href="/careers#open-roles-heading" className={styles.back}>
          <span aria-hidden="true">←</span> Back to Careers
        </Link>
      </div>
    </header>
  );
}

export function CandidateFooter({ children }: { children: React.ReactNode }) {
  return (
    <div className="bg-white min-[561px]:px-10">
      <footer className={styles.footer}>
        <span>Zentric Analytics</span>
        <span>{children}</span>
      </footer>
    </div>
  );
}
