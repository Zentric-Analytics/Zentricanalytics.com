import { describe, expect, it } from 'vitest';
import robots from '../src/app/robots';
import sitemap from '../src/app/sitemap';
import { metadata } from '../src/app/hr/layout';
describe('private workspace indexing', () => {
  it('marks the entire HR tree noindex and blocks crawler discovery', () => {
    expect(metadata.robots).toEqual({ index: false, follow: false });
    expect(robots().rules).toMatchObject({ disallow: expect.arrayContaining(['/hr', '/admin', '/track/portal', '/track/verify']) });
  });
  it('does not advertise the noindex candidate authentication page in the sitemap', () => {
    expect(sitemap().map(item => new URL(item.url).pathname)).not.toContain('/track');
    expect(sitemap().map(item => new URL(item.url).pathname)).toContain('/contact');
  });
});
