import Link from 'next/link';
import type { StageStatus } from '@/lib/hiring';
import { isComplete, isSelectable } from '@/lib/candidate-portal-state';
import applicationStyles from '../../apply/application.module.css';
import styles from './portal-layout.module.css';

type ProgressStage = { key: string; title: string; order: number; status: StageStatus; isCurrent: boolean; preparing?: boolean; attention?: boolean };
type ProgressProps = { portalStages: ProgressStage[]; selectedStageOrder?: number };
type TimelineProps = ProgressProps & { readOnly?: boolean };

function stageHref(order: number) {
  return `/track/portal?stage=${order}#selected-stage-title`;
}

function HiringTimeline({ portalStages, selectedStageOrder, readOnly }: TimelineProps) {
  return (
    <ol className={applicationStyles.journey} role="list">
      {portalStages.map(({ key, title, order, status, isCurrent, preparing, attention }) => {
        const selected = selectedStageOrder === order;
        const selectable = isSelectable(status);
        const content = <>
          <span className={`${applicationStyles.stageNumber} ${isComplete(status) ? styles.completeNumber : ''}`} aria-hidden="true">{order}</span>
          <span>{title}<small className={styles.timelineStatus}>{preparing ? 'Preparing' : status}{isCurrent && !selected ? ' · Current stage' : ''}{attention && ' · Needs attention'}</small></span>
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
    <aside className={`${applicationStyles.process} ${styles.hiringProcess}`} aria-label="Hiring process">
      <div className={applicationStyles.desktopProcess}>
        <p className={applicationStyles.processLabel}>The hiring process</p>
        <HiringTimeline {...props} />
      </div>
      <details className={applicationStyles.mobileProcess}>
        <summary>The hiring process · {props.portalStages.length} stages{props.portalStages.some(stage => stage.attention) && ' · Needs attention'}</summary>
        <HiringTimeline {...props} />
      </details>
    </aside>
  );
}
