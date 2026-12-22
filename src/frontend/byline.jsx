import React, { useEffect, useState } from 'react';
import ForgeReconciler, {
  Button,
  Inline,
  Label,
  Lozenge,
  SectionMessage,
  Spinner,
  Stack,
  Text,
  Textfield,
} from '@forge/react';
import { invoke } from '@forge/bridge';
import {
  RISK_APPEARANCE,
  STATUS_APPEARANCE,
  STATUS_LABEL,
  ageText,
  errorText,
  reasonsText,
  reviewText,
  valueFromChange,
} from './shared';

const App = () => {
  const [page, setPage] = useState(null);
  const [owner, setOwner] = useState('');
  const [reviewer, setReviewer] = useState('');
  const [dueDays, setDueDays] = useState('14');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  const apply = (result) => {
    if (!result?.page) return;
    setPage(result.page);
    setOwner(result.page.owner || '');
    setReviewer(result.page.review?.reviewer || '');
  };

  const run = async (action) => {
    setBusy(true);
    setError(null);
    try {
      apply(await action());
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    invoke('getPageFreshness')
      .then(apply)
      .catch((err) => setError(errorText(err)))
      .finally(() => setLoading(false));
  }, []);

  if (loading) {
    return (
      <Inline space="space.100" alignBlock="center">
        <Spinner />
        <Text>Checking freshness…</Text>
      </Inline>
    );
  }

  const assignReview = () => run(async () => {
    const days = Number(dueDays);
    if (dueDays.trim() === '' || !Number.isInteger(days) || days < 1) {
      throw new Error('Review due must be a whole number of days, 1 or more.');
    }
    return invoke('assignReview', { reviewer, dueInDays: days });
  });

  return (
    <Stack space="space.150">
      {error && (
        <SectionMessage appearance="error">
          <Text>{error}</Text>
        </SectionMessage>
      )}
      {page && (
        <Stack space="space.150">
          <Inline space="space.100" alignBlock="center">
            <Lozenge appearance={STATUS_APPEARANCE[page.status]}>
              {STATUS_LABEL[page.status]}
            </Lozenge>
            <Lozenge appearance={RISK_APPEARANCE[page.riskLevel]}>
              {`Risk ${page.riskScore}`}
            </Lozenge>
            <Text>
              {ageText(page)}
              {page.owner ? ` · Owner: ${page.owner}` : ' · No owner'}
            </Text>
          </Inline>
          <Text>
            {page.verifiedAt
              ? `Last verified ${page.verifiedAt.slice(0, 10)}${page.verifiedBy ? ` by ${page.verifiedBy}` : ''}.`
              : 'Nobody has verified this page with FreshPage yet.'}
            {reviewText(page) ? ` ${reviewText(page)}.` : ''}
          </Text>
          {reasonsText(page, 2) && page.riskScore >= 25 && (
            <Text>{`Why: ${reasonsText(page, 2)}`}</Text>
          )}
          <Button
            appearance="primary"
            isDisabled={busy}
            onClick={() => run(() => invoke('verifyPage'))}
          >
            {busy ? 'Saving…' : 'Verify still true'}
          </Button>
          <Stack space="space.050">
            <Label labelFor="freshpage-owner">Page owner</Label>
            <Textfield
              id="freshpage-owner"
              value={owner}
              onChange={(event) => setOwner(valueFromChange(event))}
              placeholder="Who keeps this page true?"
            />
            <Button
              isDisabled={busy}
              onClick={() => run(() => invoke('setOwner', { owner }))}
            >
              Save owner
            </Button>
          </Stack>
          <Stack space="space.050">
            <Label labelFor="freshpage-reviewer">Assign review to</Label>
            <Textfield
              id="freshpage-reviewer"
              value={reviewer}
              onChange={(event) => setReviewer(valueFromChange(event))}
              placeholder="Who should check this page?"
            />
            <Label labelFor="freshpage-due">Due in (days)</Label>
            <Textfield
              id="freshpage-due"
              value={dueDays}
              onChange={(event) => setDueDays(valueFromChange(event))}
            />
            <Button isDisabled={busy} onClick={assignReview}>
              Assign review
            </Button>
          </Stack>
        </Stack>
      )}
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
