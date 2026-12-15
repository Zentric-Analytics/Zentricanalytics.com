// Server-rendered vacancy details and the hydrated Stage 1 form must show the same instant.
export const vacancyDeadline = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'UTC', timeZoneName: 'short',
});
