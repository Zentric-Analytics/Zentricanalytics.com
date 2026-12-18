import Link from 'next/link';
import type { StageStatus } from '@/lib/hiring';
import { isComplete, isSelectable } from '@/lib/candidate-portal-state';
import applicationStyles from '../../apply/application.module.css';
import styles from './portal-layout.module.css';

type ProgressStage = { key: string; title: string; order: number; status: StageStatus; isCurrent: boolean; preparing?: boolean };
type ProgressProps = { portalStages: ProgressStage[]; selectedStageOrder?: number };
type TimelineProps = ProgressProps & { readOnly?: boolean };

function stageHref(order: number) {
  return `/track/portal?stage=${order}#selected-stage-title`;
}

function HiringTimeline({ portalStages, selectedStageOrder, readOnly }: TimelineProps) {
  return (
    <ol className={applicationStyles.journey} role="list">
      {portalStages.map(({ key, title, order, status, isCurrent, preparing }) => {
        const selected = selectedStageOrder === order;
        const selectable = isSelectable(status);
        const content = <>
          <span className={`${applicationStyles.stageNumber} ${isComplete(status) ? styles.completeNumber : ''}`} aria-hidden="true">{order}</span>
          <span>{title}<small className={styles.timelineStatus}>{preparing ? 'Preparing' : status}{isCurrent ? ' · Current stage' : ''}{selected && !isCurrent ? ' · Selected' : ''}</small></span>
        </>;

        return (
          <li key={key} data-status={status} aria-current={selected ? 'step' : undefined}>
            {!readOnly && selectable ? <Link className={styles.timelineItem} href={stageHref(order)}>{content}</Link>
              : <span className={styles.timelineItem} aria-disabled={!selectable ? true : undefined}>{content}</span>}
          </li>
        );
      })}
    </ol>
  );
}

export function PortalHiringProcess(props: TimelineProps) {
  return (
    <aside className={styles.hiringProcess} aria-labelledby="portal-progress-title">
      <details open>
        <summary id="portal-progress-title" className={applicationStyles.processLabel}>Application progress</summary>
        <HiringTimeline {...props} />
      </details>
    </aside>
  );
}
