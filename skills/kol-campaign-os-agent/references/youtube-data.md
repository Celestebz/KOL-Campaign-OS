# YouTube data for external Agent discovery

Use authenticated GET `/api/agent/youtube/{resource}` through the bundled
OS client. The server uses the authenticated owner's saved Maton Gateway
configuration; credentials are never returned. No AI configuration, Strategy,
campaign, Finder task, candidate import or OS creator write is required.
These calls consume upstream YouTube/Maton quota; configuration does not
prove available or free quota. Never silently fall back to a paid provider.

Resources and query parameters:

- `search?q=brush%20mower&maxResults=10`: video discovery. Optional `pageToken`,
  `order` (`date`, `rating`, `relevance`, `title`, `viewCount`), `regionCode`,
  `relevanceLanguage`, `publishedAfter` (UTC timestamp), `channelId`.
- `channels?id=UC...` or `channels?forHandle=@example` or
  `channels?forUsername=example`: exactly one lookup. Channel snippet,
  statistics and contentDetails (including the uploads playlist).
- `playlist-items?playlistId=UU...&maxResults=50&pageToken=...`: uploads feed.
- `videos?id=video1,video2`: up to 50 IDs, with snippet, statistics and duration.

`maxResults` is 1–50, default 10 on paginated resources. Preserve returned
`nextPageToken`; stop when absent. At most 30 calls/minute/account; use
sequential bounded batches and stop on quota/auth errors (402/429/502).
Do not blindly retry failing calls or claim a quota balance that was not returned.

Response: `{success:true,data:{provider:"maton_gateway",fetched_at:...,data:{items,
nextPageToken,pageInfo,...}}}`. Raw YouTube items are retained, not AI judgments.
`regionCode=US` scopes search availability, not the creator's residence.
Validate residence, business email, update cadence and product evidence
separately. Missing email/country is unknown, never inferred from language.

External Agent calculates requested medians from observed video view counts,
retains sample IDs, dates, values, formats and retrieval time, and labels the
window explicitly. YouTube-derived medians are not Nox median_views. Follow
the user's chosen sample rule; do not silently replace a source-specific metric.
Check Shorts/live publication separately when assessing update cadence.

For Feishu-only discovery, the Agent verifies product fit, checks all relevant
contact-history tables, and writes only the user-authorized Feishu destination.
Existing identities receive missing SKU/evidence additions preserving prior data.
No OS intake, internal analyze/generate call, approval or email send is needed.
