import Alert from '@app/components/Common/Alert';
import Badge from '@app/components/Common/Badge';
import Modal from '@app/components/Common/Modal';
import type { RequestOverrides } from '@app/components/RequestModal/AdvancedRequester';
import AdvancedRequester from '@app/components/RequestModal/AdvancedRequester';
import QuotaDisplay from '@app/components/RequestModal/QuotaDisplay';
import SearchByNameModal from '@app/components/RequestModal/SearchByNameModal';
import useSettings from '@app/hooks/useSettings';
import useToasts from '@app/hooks/useToasts';
import { useUser } from '@app/hooks/useUser';
import globalMessages from '@app/i18n/globalMessages';
import defineMessages from '@app/utils/defineMessages';
import { ANIME_KEYWORD_ID } from '@server/api/themoviedb/constants';
import {
  canBypassOppositeQualityRequestConflict,
  classifyOppositeQualityConflict,
  isOppositeQualityRequestConflict,
  MediaRequestStatus,
  MediaStatus,
  type OppositeQualityConflict,
} from '@server/constants/media';
import type { MediaRequest } from '@server/entity/MediaRequest';
import type SeasonRequest from '@server/entity/SeasonRequest';
import type { NonFunctionProperties } from '@server/interfaces/api/common';
import type { QuotaResponse } from '@server/interfaces/api/userInterfaces';
import { Permission } from '@server/lib/permissions';
import type { TvDetails } from '@server/models/Tv';
import type { AxiosError } from 'axios';
import axios from 'axios';
import { useCallback, useMemo, useState } from 'react';
import { useIntl } from 'react-intl';
import useSWR, { mutate } from 'swr';

const messages = defineMessages('components.RequestModal', {
  requestadmin: 'This request will be approved automatically.',
  requestSuccess: '<strong>{title}</strong> requested successfully!',
  requestseriestitle: 'Request Series',
  requestseries4ktitle: 'Request Series in 4K',
  edit: 'Edit Request',
  approve: 'Approve Request',
  cancel: 'Cancel Request',
  pendingrequest: 'Pending Request',
  pending4krequest: 'Pending 4K Request',
  requestfrom: "{username}'s request is pending approval.",
  requestseasons:
    'Request {seasonCount} {seasonCount, plural, one {Season} other {Seasons}}',
  requestseasons4k:
    'Request {seasonCount} {seasonCount, plural, one {Season} other {Seasons}} in 4K',
  alreadyrequested: 'Already Requested',
  selectseason: 'Select Season(s)',
  season: 'Season',
  numberofepisodes: '# of Episodes',
  seasonnumber: 'Season {number}',
  errorediting: 'Something went wrong while editing the request.',
  requestedited: 'Request for <strong>{title}</strong> edited successfully!',
  requestApproved: 'Request for <strong>{title}</strong> approved!',
  requestcancelled: 'Request for <strong>{title}</strong> canceled.',
  autoapproval: 'Automatic Approval',
  requesterror: 'Something went wrong while submitting the request.',
  noSeasonsAvailable:
    'All of the selected seasons are already requested or available.',
  pendingapproval: 'Your request is pending approval.',
  selectfewerseasons: 'Select fewer than all seasons.',
  singleSeasonOnlyTitle: 'One Season at a Time',
  singleSeasonOnlyMessage:
    'Please request one season at a time. Older downloads are deleted automatically as storage space runs low',
  oppositeRequestedTitle: 'Already Requested',
  oppositePartiallyAvailableTitle: 'Partially Available',
  oppositeAvailableTitle: 'Already Available',
  oppositeMixedTitle: 'Already Requested or Available',
  oppositeRequestedDescription: 'already requested',
  oppositePartiallyAvailableDescription: 'partially available',
  oppositeAvailableDescription: 'already available',
  oppositeMixedDescription: 'already requested or available',
  confirmOppositeResolutionMessage:
    '{seasonCount, plural, one {{seasonList} is} other {{seasonList} are}} {conflictDescription} in {existingResolution}. Do you also want to request {requestedResolution}?',
  blockedOppositeResolutionMessage:
    '{seasonCount, plural, one {{seasonList} is} other {{seasonList} are}} {conflictDescription} in {existingResolution}, so {seasonCount, plural, one {it cannot} other {they cannot}} be requested in {requestedResolution} from this account.',
  requestAnyway: 'Request Anyway',
  imSure: "I'm Sure",
  standardResolution: '1080p',
  fourKResolution: '4K',
});

interface RequestModalProps extends React.HTMLAttributes<HTMLDivElement> {
  tmdbId: number;
  onCancel?: () => void;
  onComplete?: (newStatus: MediaStatus) => void;
  onUpdating?: (isUpdating: boolean) => void;
  is4k?: boolean;
  editRequest?: NonFunctionProperties<MediaRequest>;
}

const TvRequestModal = ({
  onCancel,
  onComplete,
  tmdbId,
  onUpdating,
  editRequest,
  is4k = false,
}: RequestModalProps) => {
  const settings = useSettings();
  const { addToast } = useToasts();
  const editingSeasons: number[] = (editRequest?.seasons ?? []).map(
    (season) => season.seasonNumber
  );
  const { data, error } = useSWR<TvDetails>(`/api/v1/tv/${tmdbId}`);
  const [requestOverrides, setRequestOverrides] =
    useState<RequestOverrides | null>(null);
  const [selectedSeasons, setSelectedSeasons] = useState<number[]>(
    editRequest ? editingSeasons : []
  );
  const [hideRequestModal, setHideRequestModal] = useState(false);
  const [showSingleSeasonWarning, setShowSingleSeasonWarning] = useState(false);
  const [showOppositeResolutionWarning, setShowOppositeResolutionWarning] =
    useState(false);
  const [
    confirmOppositeResolutionRequest,
    setConfirmOppositeResolutionRequest,
  ] = useState(false);
  const intl = useIntl();
  const { user, hasPermission } = useUser();
  const canOverrideQualityConflict = canBypassOppositeQualityRequestConflict(
    user?.id
  );
  const [searchModal, setSearchModal] = useState<{
    show: boolean;
  }>({
    show: true,
  });
  const [tvdbId, setTvdbId] = useState<number | undefined>(undefined);
  const { data: quota } = useSWR<QuotaResponse>(
    user &&
      (!requestOverrides?.user?.id || hasPermission(Permission.MANAGE_USERS))
      ? `/api/v1/user/${requestOverrides?.user?.id ?? user.id}/quota`
      : null
  );

  const currentlyRemaining =
    (quota?.tv.remaining ?? 0) -
    selectedSeasons.length +
    (editRequest?.seasons ?? []).length;

  const getResolutionLabel = useCallback(
    (use4k: boolean) =>
      intl.formatMessage(
        use4k ? messages.fourKResolution : messages.standardResolution
      ),
    [intl]
  );

  const updateRequest = async (alsoApproveRequest = false) => {
    if (!editRequest) {
      return;
    }

    if (onUpdating) {
      onUpdating(true);
      mutate('/api/v1/request/count');
    }

    try {
      if (selectedSeasons.length > 0) {
        const response = await axios.put(`/api/v1/request/${editRequest.id}`, {
          mediaType: 'tv',
          serverId: requestOverrides?.server,
          profileId: requestOverrides?.profile,
          rootFolder: requestOverrides?.folder,
          languageProfileId: requestOverrides?.language,
          userId: requestOverrides?.user?.id,
          tags: requestOverrides?.tags,
          seasons: selectedSeasons.sort((a, b) => a - b),
        });

        // 202: the edit left no seasons to request, so nothing was changed
        if (response.status === 202) {
          addToast(intl.formatMessage(messages.noSeasonsAvailable), {
            appearance: 'info',
            autoDismiss: true,
          });
          return;
        }

        if (alsoApproveRequest) {
          await axios.post(`/api/v1/request/${editRequest.id}/approve`);
        }
      } else {
        await axios.delete(`/api/v1/request/${editRequest.id}`);
      }
      mutate('/api/v1/request?filter=all&take=10&sort=modified&skip=0');
      mutate('/api/v1/request/count');

      addToast(
        <span>
          {selectedSeasons.length > 0
            ? intl.formatMessage(
                alsoApproveRequest
                  ? messages.requestApproved
                  : messages.requestedited,
                {
                  title: data?.name,
                  strong: (msg: React.ReactNode) => <strong>{msg}</strong>,
                }
              )
            : intl.formatMessage(messages.requestcancelled, {
                title: data?.name,
                strong: (msg: React.ReactNode) => <strong>{msg}</strong>,
              })}
        </span>,
        {
          appearance: 'success',
          autoDismiss: true,
        }
      );
      if (onComplete) {
        onComplete(MediaStatus.PENDING);
      }
    } catch {
      addToast(<span>{intl.formatMessage(messages.errorediting)}</span>, {
        appearance: 'error',
        autoDismiss: true,
      });
    } finally {
      if (onUpdating) {
        onUpdating(false);
      }
    }
  };

  const getAllSeasons = useCallback((): number[] => {
    let allSeasons = (data?.seasons ?? []).filter(
      (season) => season.episodeCount !== 0
    );
    if (!settings.currentSettings.enableSpecialEpisodes) {
      allSeasons = allSeasons.filter((season) => season.seasonNumber > 0);
    }
    return allSeasons.map((season) => season.seasonNumber);
  }, [data?.seasons, settings.currentSettings.enableSpecialEpisodes]);

  const getAllRequestedSeasons = useCallback((): number[] => {
    const requestedSeasons = (data?.mediaInfo?.requests ?? [])
      .filter(
        (request) =>
          request.is4k === is4k &&
          request.status !== MediaRequestStatus.DECLINED &&
          request.status !== MediaRequestStatus.COMPLETED
      )
      .reduce((requestedSeasons, request) => {
        return [
          ...requestedSeasons,
          ...request.seasons
            .filter(
              (season) =>
                season.status !== MediaRequestStatus.COMPLETED &&
                !editingSeasons.includes(season.seasonNumber)
            )
            .map((sr) => sr.seasonNumber),
        ];
      }, [] as number[]);

    const availableSeasons = (data?.mediaInfo?.seasons ?? [])
      .filter(
        (season) =>
          (season[is4k ? 'status4k' : 'status'] === MediaStatus.AVAILABLE ||
            season[is4k ? 'status4k' : 'status'] ===
              MediaStatus.PARTIALLY_AVAILABLE ||
            season[is4k ? 'status4k' : 'status'] === MediaStatus.PROCESSING) &&
          !requestedSeasons.includes(season.seasonNumber)
      )
      .map((season) => season.seasonNumber);

    return [...requestedSeasons, ...availableSeasons];
  }, [
    data?.mediaInfo?.requests,
    data?.mediaInfo?.seasons,
    editingSeasons,
    is4k,
  ]);

  const isSelectedSeason = (seasonNumber: number): boolean =>
    selectedSeasons.includes(seasonNumber);

  const seasonsToRequest = useMemo(
    () =>
      settings.currentSettings.partialRequestsEnabled
        ? selectedSeasons.sort((a, b) => a - b)
        : getAllSeasons().filter(
            (season) =>
              !getAllRequestedSeasons().includes(season) && season !== 0
          ),
    [
      settings.currentSettings.partialRequestsEnabled,
      selectedSeasons,
      getAllSeasons,
      getAllRequestedSeasons,
    ]
  );

  const oppositeResolutionAvailableSeasons = useMemo(
    () =>
      seasonsToRequest.filter((seasonNumber) => {
        const season = data?.mediaInfo?.seasons?.find(
          (mediaSeason) => mediaSeason.seasonNumber === seasonNumber
        );

        return isOppositeQualityRequestConflict(
          season?.[is4k ? 'status' : 'status4k']
        );
      }),
    [data?.mediaInfo?.seasons, is4k, seasonsToRequest]
  );
  const oppositeResolutionConflict = useMemo(
    () =>
      classifyOppositeQualityConflict(
        oppositeResolutionAvailableSeasons.map((seasonNumber) => {
          const season = data?.mediaInfo?.seasons?.find(
            (mediaSeason) => mediaSeason.seasonNumber === seasonNumber
          );

          return season?.[is4k ? 'status' : 'status4k'];
        })
      ),
    [data?.mediaInfo?.seasons, is4k, oppositeResolutionAvailableSeasons]
  );
  const formatSeasonList = useCallback(
    (seasonNumbers: number[]) =>
      seasonNumbers
        .map((seasonNumber) =>
          intl.formatMessage(messages.seasonnumber, {
            number: seasonNumber,
          })
        )
        .join(', '),
    [intl]
  );
  const getConflictTitle = useCallback(
    (conflict: OppositeQualityConflict) =>
      intl.formatMessage(
        conflict === 'requested'
          ? messages.oppositeRequestedTitle
          : conflict === 'partiallyAvailable'
            ? messages.oppositePartiallyAvailableTitle
            : conflict === 'available'
              ? messages.oppositeAvailableTitle
              : messages.oppositeMixedTitle
      ),
    [intl]
  );
  const getConflictDescription = useCallback(
    (conflict: OppositeQualityConflict) =>
      intl.formatMessage(
        conflict === 'requested'
          ? messages.oppositeRequestedDescription
          : conflict === 'partiallyAvailable'
            ? messages.oppositePartiallyAvailableDescription
            : conflict === 'available'
              ? messages.oppositeAvailableDescription
              : messages.oppositeMixedDescription
      ),
    [intl]
  );

  const sendRequest = useCallback(async () => {
    const requestingWholeSeries =
      settings.currentSettings.partialRequestsEnabled &&
      getAllSeasons()
        .filter(
          (seasonNumber) =>
            !getAllRequestedSeasons().includes(seasonNumber) &&
            seasonNumber !== 0
        )
        .every((seasonNumber) => selectedSeasons.includes(seasonNumber)) &&
      getAllSeasons().filter(
        (seasonNumber) =>
          !getAllRequestedSeasons().includes(seasonNumber) && seasonNumber !== 0
      ).length > 1;

    if (
      settings.currentSettings.partialRequestsEnabled &&
      selectedSeasons.length === 0
    ) {
      return;
    }

    if (selectedSeasons.length > 1) {
      setShowSingleSeasonWarning(true);
      return;
    }

    if (requestingWholeSeries) {
      addToast(intl.formatMessage(messages.selectfewerseasons), {
        appearance: 'error',
        autoDismiss: true,
      });
      return;
    }

    if (onUpdating) {
      onUpdating(true);
      mutate('/api/v1/request/count');
    }

    try {
      let overrideParams = {};
      if (requestOverrides) {
        overrideParams = {
          serverId: requestOverrides.server,
          profileId: requestOverrides.profile,
          rootFolder: requestOverrides.folder,
          languageProfileId: requestOverrides.language,
          userId: requestOverrides?.user?.id,
          tags: requestOverrides.tags,
        };
      }
      const response = await axios.post<MediaRequest | { message: string }>(
        '/api/v1/request',
        {
          mediaId: data?.id,
          tvdbId: tvdbId ?? data?.externalIds.tvdbId,
          mediaType: 'tv',
          is4k,
          ignoreQuota: requestOverrides?.ignoreQuota,
          seasons: seasonsToRequest,
          ...overrideParams,
        }
      );
      mutate('/api/v1/request?filter=all&take=10&sort=modified&skip=0');

      if (response.data && 'media' in response.data) {
        if (onComplete) {
          onComplete(response.data.media.status);
        }
        addToast(
          <span>
            {intl.formatMessage(messages.requestSuccess, {
              title: data?.name,
              strong: (msg: React.ReactNode) => <strong>{msg}</strong>,
            })}
          </span>,
          { appearance: 'success', autoDismiss: true }
        );
      } else if (response.status === 202) {
        // 202: every requested season is already covered, nothing new to request
        addToast(intl.formatMessage(messages.noSeasonsAvailable), {
          appearance: 'info',
          autoDismiss: true,
        });
      }
    } catch (error) {
      setHideRequestModal(false);
      addToast(
        (error as AxiosError<{ message?: string }>).response?.data?.message ??
          intl.formatMessage(messages.requesterror),
        {
          appearance: 'error',
          autoDismiss: true,
        }
      );
    } finally {
      if (onUpdating) {
        onUpdating(false);
      }
    }
  }, [
    settings.currentSettings.partialRequestsEnabled,
    selectedSeasons,
    onUpdating,
    requestOverrides,
    data?.id,
    data?.externalIds.tvdbId,
    data?.name,
    tvdbId,
    is4k,
    seasonsToRequest,
    onComplete,
    addToast,
    intl,
    getAllSeasons,
    getAllRequestedSeasons,
  ]);

  const handleRequest = useCallback(() => {
    if (
      oppositeResolutionAvailableSeasons.length > 0 &&
      !showOppositeResolutionWarning
    ) {
      setShowOppositeResolutionWarning(true);
      setConfirmOppositeResolutionRequest(false);
      return;
    }

    setShowOppositeResolutionWarning(false);
    setConfirmOppositeResolutionRequest(false);
    void sendRequest();
  }, [
    oppositeResolutionAvailableSeasons.length,
    sendRequest,
    showOppositeResolutionWarning,
  ]);

  const toggleSeason = (seasonNumber: number): void => {
    // If this season already has a pending request, don't allow it to be toggled
    if (getAllRequestedSeasons().includes(seasonNumber)) {
      return;
    }

    // If there are no more remaining requests available, block toggle
    if (
      quota?.tv.limit &&
      currentlyRemaining <= 0 &&
      !isSelectedSeason(seasonNumber)
    ) {
      return;
    }

    if (selectedSeasons.includes(seasonNumber)) {
      setSelectedSeasons((seasons) =>
        seasons.filter((sn) => sn !== seasonNumber)
      );
    } else {
      if (selectedSeasons.length >= 1) {
        setShowSingleSeasonWarning(true);
        return;
      }

      setSelectedSeasons((seasons) => [...seasons, seasonNumber]);
    }
  };

  const unrequestedSeasons = getAllSeasons().filter(
    (season) => !getAllRequestedSeasons().includes(season)
  );
  const requestableStandardSeasons = unrequestedSeasons.filter(
    (seasonNumber) => seasonNumber !== 0
  );
  const isRequestingWholeSeries =
    settings.currentSettings.partialRequestsEnabled &&
    requestableStandardSeasons.length > 1 &&
    requestableStandardSeasons.every((seasonNumber) =>
      selectedSeasons.includes(seasonNumber)
    );

  const getSeasonRequest = (
    seasonNumber: number
  ): SeasonRequest | undefined => {
    let seasonRequest: SeasonRequest | undefined;

    if (
      data?.mediaInfo &&
      (data.mediaInfo.requests || []).filter(
        (request) =>
          request.is4k === is4k &&
          request.status !== MediaRequestStatus.DECLINED &&
          request.status !== MediaRequestStatus.COMPLETED
      ).length > 0
    ) {
      data.mediaInfo.requests
        .filter(
          (request) =>
            request.is4k === is4k &&
            request.status !== MediaRequestStatus.DECLINED &&
            request.status !== MediaRequestStatus.COMPLETED
        )
        .forEach((request) => {
          if (!seasonRequest) {
            seasonRequest = request.seasons.find(
              (season) =>
                season.seasonNumber === seasonNumber &&
                season.status !== MediaRequestStatus.COMPLETED
            );
          }
        });
    }

    return seasonRequest;
  };

  const isOwner = editRequest && editRequest.requestedBy.id === user?.id;

  return data && !error && !data.externalIds.tvdbId && searchModal.show ? (
    <SearchByNameModal
      tvdbId={tvdbId}
      setTvdbId={setTvdbId}
      closeModal={() => setSearchModal({ show: false })}
      onCancel={onCancel}
      modalTitle={intl.formatMessage(
        is4k ? messages.requestseries4ktitle : messages.requestseriestitle
      )}
      modalSubTitle={data.name}
      tmdbId={tmdbId}
      backdrop={`https://image.tmdb.org/t/p/w1920_and_h800_multi_faces/${data?.backdropPath}`}
    />
  ) : (
    <>
      {!showOppositeResolutionWarning &&
        !showSingleSeasonWarning &&
        !hideRequestModal && (
          <Modal
            loading={!data && !error}
            backgroundClickable
            onCancel={tvdbId ? () => setSearchModal({ show: true }) : onCancel}
            onOk={() =>
              editRequest
                ? hasPermission(Permission.MANAGE_REQUESTS)
                  ? updateRequest(true)
                  : updateRequest()
                : handleRequest()
            }
            title={intl.formatMessage(
              editRequest
                ? is4k
                  ? messages.pending4krequest
                  : messages.pendingrequest
                : is4k
                  ? messages.requestseries4ktitle
                  : messages.requestseriestitle
            )}
            subTitle={data?.name}
            okText={
              editRequest
                ? selectedSeasons.length === 0
                  ? intl.formatMessage(messages.cancel)
                  : hasPermission(Permission.MANAGE_REQUESTS)
                    ? intl.formatMessage(messages.approve)
                    : intl.formatMessage(messages.edit)
                : unrequestedSeasons.length === 0
                  ? intl.formatMessage(messages.alreadyrequested)
                  : !settings.currentSettings.partialRequestsEnabled
                    ? intl.formatMessage(
                        is4k ? globalMessages.request4k : globalMessages.request
                      )
                    : isRequestingWholeSeries
                      ? intl.formatMessage(messages.selectfewerseasons)
                      : selectedSeasons.length === 0
                        ? intl.formatMessage(messages.selectseason)
                        : intl.formatMessage(
                            is4k
                              ? messages.requestseasons4k
                              : messages.requestseasons,
                            {
                              seasonCount: selectedSeasons.length,
                            }
                          )
            }
            okDisabled={
              editRequest
                ? false
                : !settings.currentSettings.partialRequestsEnabled &&
                    quota?.tv.limit &&
                    unrequestedSeasons.length > quota.tv.limit &&
                    !requestOverrides?.ignoreQuota
                  ? true
                  : unrequestedSeasons.length === 0 ||
                    isRequestingWholeSeries ||
                    (settings.currentSettings.partialRequestsEnabled &&
                      selectedSeasons.length === 0)
            }
            okButtonType={
              editRequest
                ? settings.currentSettings.partialRequestsEnabled &&
                  selectedSeasons.length === 0
                  ? 'danger'
                  : hasPermission(Permission.MANAGE_REQUESTS)
                    ? 'success'
                    : 'primary'
                : 'primary'
            }
            cancelText={
              editRequest
                ? intl.formatMessage(globalMessages.close)
                : tvdbId
                  ? intl.formatMessage(globalMessages.back)
                  : intl.formatMessage(globalMessages.cancel)
            }
            backdrop={`https://image.tmdb.org/t/p/w1920_and_h800_multi_faces/${data?.backdropPath}`}
          >
            {editRequest
              ? isOwner
                ? intl.formatMessage(messages.pendingapproval)
                : intl.formatMessage(messages.requestfrom, {
                    username: editRequest?.requestedBy.displayName,
                  })
              : null}
            {hasPermission(
              [
                Permission.MANAGE_REQUESTS,
                is4k ? Permission.AUTO_APPROVE_4K : Permission.AUTO_APPROVE,
                is4k
                  ? Permission.AUTO_APPROVE_4K_TV
                  : Permission.AUTO_APPROVE_TV,
              ],
              { type: 'or' }
            ) &&
              !(
                quota?.tv.limit &&
                !settings.currentSettings.partialRequestsEnabled &&
                unrequestedSeasons.length > (quota?.tv.remaining ?? 0)
              ) &&
              getAllRequestedSeasons().length < getAllSeasons().length &&
              !editRequest && (
                <div className="mt-6">
                  <Alert
                    title={intl.formatMessage(messages.requestadmin)}
                    type="info"
                  />
                </div>
              )}
            {(quota?.tv.limit ?? 0) > 0 && (
              <QuotaDisplay
                mediaType="tv"
                quota={quota?.tv}
                remaining={
                  !settings.currentSettings.partialRequestsEnabled &&
                  unrequestedSeasons.length > (quota?.tv.remaining ?? 0) &&
                  !requestOverrides?.ignoreQuota
                    ? 0
                    : currentlyRemaining
                }
                userOverride={
                  requestOverrides?.user &&
                  requestOverrides.user.id !== user?.id
                    ? requestOverrides?.user?.id
                    : undefined
                }
                overLimit={
                  !settings.currentSettings.partialRequestsEnabled &&
                  unrequestedSeasons.length > (quota?.tv.remaining ?? 0) &&
                  !requestOverrides?.ignoreQuota
                    ? unrequestedSeasons.length
                    : undefined
                }
              />
            )}
            <div className="flex flex-col">
              <div className="-mx-4 sm:mx-0">
                <div className="inline-block min-w-full py-2 align-middle">
                  <div className="overflow-hidden border border-gray-700 shadow backdrop-blur sm:rounded-lg">
                    <table className="min-w-full">
                      <thead>
                        <tr>
                          <th
                            className={`w-16 bg-gray-700/80 px-4 py-3 ${
                              !settings.currentSettings
                                .partialRequestsEnabled && 'hidden'
                            }`}
                          />
                          <th className="bg-gray-700/80 px-1 py-3 text-left text-xs font-medium uppercase leading-4 tracking-wider text-gray-200 md:px-6">
                            {intl.formatMessage(messages.season)}
                          </th>
                          <th className="bg-gray-700/80 px-5 py-3 text-left text-xs font-medium uppercase leading-4 tracking-wider text-gray-200 md:px-6">
                            {intl.formatMessage(messages.numberofepisodes)}
                          </th>
                          <th className="bg-gray-700/80 px-2 py-3 text-left text-xs font-medium uppercase leading-4 tracking-wider text-gray-200 md:px-6">
                            {intl.formatMessage(globalMessages.status)}
                          </th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-gray-700">
                        {data?.seasons
                          .filter(
                            (season) =>
                              season.episodeCount !== 0 &&
                              (settings.currentSettings.enableSpecialEpisodes ||
                                season.seasonNumber !== 0)
                          )
                          .map((season) => {
                            const seasonRequest = getSeasonRequest(
                              season.seasonNumber
                            );
                            const mediaSeason = data?.mediaInfo?.seasons.find(
                              (sn) =>
                                sn.seasonNumber === season.seasonNumber &&
                                sn[is4k ? 'status4k' : 'status'] !==
                                  MediaStatus.UNKNOWN &&
                                sn[is4k ? 'status4k' : 'status'] !==
                                  MediaStatus.DELETED
                            );
                            return (
                              <tr key={`season-${season.id}`}>
                                <td
                                  className={`whitespace-nowrap px-4 py-4 text-sm font-medium leading-5 text-gray-100 ${
                                    !settings.currentSettings
                                      .partialRequestsEnabled && 'hidden'
                                  }`}
                                >
                                  <span
                                    role="checkbox"
                                    tabIndex={0}
                                    aria-checked={
                                      !!mediaSeason ||
                                      (!!seasonRequest &&
                                        !editingSeasons.includes(
                                          season.seasonNumber
                                        )) ||
                                      isSelectedSeason(season.seasonNumber)
                                    }
                                    onClick={() =>
                                      toggleSeason(season.seasonNumber)
                                    }
                                    onKeyDown={(e) => {
                                      if (
                                        e.key === 'Enter' ||
                                        e.key === 'Space'
                                      ) {
                                        toggleSeason(season.seasonNumber);
                                      }
                                    }}
                                    className={`relative inline-flex h-5 w-10 flex-shrink-0 cursor-pointer items-center justify-center pt-2 focus:outline-none ${
                                      mediaSeason ||
                                      (quota?.tv.limit &&
                                        currentlyRemaining <= 0 &&
                                        !isSelectedSeason(
                                          season.seasonNumber
                                        )) ||
                                      (!!seasonRequest &&
                                        !editingSeasons.includes(
                                          season.seasonNumber
                                        ))
                                        ? 'opacity-50'
                                        : ''
                                    }`}
                                  >
                                    <span
                                      aria-hidden="true"
                                      className={`${
                                        !!mediaSeason ||
                                        (!!seasonRequest &&
                                          !editingSeasons.includes(
                                            season.seasonNumber
                                          )) ||
                                        isSelectedSeason(season.seasonNumber)
                                          ? 'bg-indigo-500'
                                          : 'bg-gray-700'
                                      } absolute mx-auto h-4 w-9 rounded-full transition-colors duration-200 ease-in-out`}
                                    />
                                    <span
                                      aria-hidden="true"
                                      className={`${
                                        !!mediaSeason ||
                                        (!!seasonRequest &&
                                          !editingSeasons.includes(
                                            season.seasonNumber
                                          )) ||
                                        isSelectedSeason(season.seasonNumber)
                                          ? 'translate-x-5'
                                          : 'translate-x-0'
                                      } absolute left-0 inline-block h-5 w-5 rounded-full border border-gray-200 bg-white shadow transition-transform duration-200 ease-in-out group-focus:border-blue-300 group-focus:ring`}
                                    />
                                  </span>
                                </td>
                                <td className="whitespace-nowrap px-1 py-4 text-sm font-medium leading-5 text-gray-100 md:px-6">
                                  {season.seasonNumber === 0
                                    ? intl.formatMessage(
                                        globalMessages.specials
                                      )
                                    : intl.formatMessage(
                                        messages.seasonnumber,
                                        {
                                          number: season.seasonNumber,
                                        }
                                      )}
                                </td>
                                <td className="whitespace-nowrap px-5 py-4 text-sm leading-5 text-gray-200 md:px-6">
                                  {season.episodeCount}
                                </td>
                                <td className="whitespace-nowrap py-4 pr-2 text-sm leading-5 text-gray-200 md:px-6">
                                  {!seasonRequest && !mediaSeason && (
                                    <Badge>
                                      {intl.formatMessage(
                                        globalMessages.notrequested
                                      )}
                                    </Badge>
                                  )}
                                  {!mediaSeason &&
                                    seasonRequest?.status ===
                                      MediaRequestStatus.PENDING && (
                                      <Badge badgeType="warning">
                                        {intl.formatMessage(
                                          globalMessages.pending
                                        )}
                                      </Badge>
                                    )}
                                  {((!mediaSeason &&
                                    seasonRequest?.status ===
                                      MediaRequestStatus.APPROVED) ||
                                    mediaSeason?.[
                                      is4k ? 'status4k' : 'status'
                                    ] === MediaStatus.PROCESSING) && (
                                    <Badge badgeType="primary">
                                      {intl.formatMessage(
                                        globalMessages.requested
                                      )}
                                    </Badge>
                                  )}
                                  {mediaSeason?.[
                                    is4k ? 'status4k' : 'status'
                                  ] === MediaStatus.PARTIALLY_AVAILABLE && (
                                    <Badge badgeType="success">
                                      {intl.formatMessage(
                                        globalMessages.partiallyavailable
                                      )}
                                    </Badge>
                                  )}
                                  {mediaSeason?.[
                                    is4k ? 'status4k' : 'status'
                                  ] === MediaStatus.AVAILABLE && (
                                    <Badge badgeType="success">
                                      {intl.formatMessage(
                                        globalMessages.available
                                      )}
                                    </Badge>
                                  )}
                                </td>
                              </tr>
                            );
                          })}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>
            </div>
            {(hasPermission(Permission.REQUEST_ADVANCED) ||
              hasPermission(Permission.MANAGE_REQUESTS)) && (
              <AdvancedRequester
                type="tv"
                tmdbId={tmdbId}
                is4k={is4k}
                isAnime={data?.keywords.some(
                  (keyword) => keyword.id === ANIME_KEYWORD_ID
                )}
                quota={quota}
                onChange={(overrides) => setRequestOverrides(overrides)}
                requestUser={editRequest?.requestedBy}
                requestId={editRequest?.id}
                defaultOverrides={
                  editRequest
                    ? {
                        folder: editRequest.rootFolder,
                        profile: editRequest.profileId,
                        server: editRequest.serverId,
                        language: editRequest.languageProfileId,
                        tags: editRequest.tags,
                      }
                    : undefined
                }
              />
            )}
          </Modal>
        )}
      {showSingleSeasonWarning && (
        <Modal
          backgroundClickable
          onCancel={() => setShowSingleSeasonWarning(false)}
          onOk={() => setShowSingleSeasonWarning(false)}
          hideCancelButton
          wrapHeader
          compactBackdrop
          dialogClass="mx-3 rounded-lg sm:mx-0 sm:max-w-xl"
          okButtonProps={{
            className: 'ml-0 w-full sm:ml-3 sm:w-auto',
          }}
          title={intl.formatMessage(messages.singleSeasonOnlyTitle)}
          subTitle={data?.name}
          okText={intl.formatMessage(globalMessages.close)}
          cancelText={undefined}
          backdrop={`https://image.tmdb.org/t/p/w1920_and_h800_multi_faces/${data?.backdropPath}`}
        >
          <p className="text-sm text-gray-300">
            {intl.formatMessage(messages.singleSeasonOnlyMessage)}
          </p>
        </Modal>
      )}
      {showOppositeResolutionWarning && (
        <Modal
          backgroundClickable
          onCancel={() => {
            setShowOppositeResolutionWarning(false);
            setConfirmOppositeResolutionRequest(false);
          }}
          hideCancelButton={!canOverrideQualityConflict}
          wrapHeader
          compactBackdrop
          dialogClass="mx-3 rounded-lg sm:mx-0 sm:max-w-xl"
          buttonContainerClass={
            canOverrideQualityConflict
              ? 'flex-col-reverse sm:flex-row-reverse'
              : undefined
          }
          okButtonProps={{
            className: canOverrideQualityConflict
              ? 'ml-0 mt-2 w-full sm:ml-3 sm:mt-0 sm:w-auto'
              : 'ml-0 w-full sm:ml-3 sm:w-auto',
          }}
          cancelButtonProps={
            canOverrideQualityConflict
              ? {
                  className: 'ml-0 w-full sm:w-auto',
                }
              : undefined
          }
          onOk={() => {
            if (!canOverrideQualityConflict) {
              setShowOppositeResolutionWarning(false);
              setConfirmOppositeResolutionRequest(false);
              return;
            }

            if (!confirmOppositeResolutionRequest) {
              setConfirmOppositeResolutionRequest(true);
              return;
            }

            setHideRequestModal(true);
            setShowOppositeResolutionWarning(false);
            setConfirmOppositeResolutionRequest(false);
            void sendRequest();
          }}
          title={
            oppositeResolutionConflict
              ? getConflictTitle(oppositeResolutionConflict)
              : undefined
          }
          subTitle={data?.name}
          okText={
            !canOverrideQualityConflict
              ? intl.formatMessage(globalMessages.close)
              : confirmOppositeResolutionRequest
                ? intl.formatMessage(messages.imSure)
                : intl.formatMessage(messages.requestAnyway)
          }
          okButtonType={canOverrideQualityConflict ? 'danger' : 'primary'}
          cancelText={
            canOverrideQualityConflict
              ? intl.formatMessage(globalMessages.cancel)
              : undefined
          }
          backdrop={`https://image.tmdb.org/t/p/w1920_and_h800_multi_faces/${data?.backdropPath}`}
        >
          {canOverrideQualityConflict ? (
            <p className="text-sm text-gray-300">
              {intl.formatMessage(messages.confirmOppositeResolutionMessage, {
                seasonCount: oppositeResolutionAvailableSeasons.length,
                seasonList: formatSeasonList(
                  oppositeResolutionAvailableSeasons
                ),
                conflictDescription: oppositeResolutionConflict
                  ? getConflictDescription(oppositeResolutionConflict)
                  : '',
                existingResolution: getResolutionLabel(!is4k),
                requestedResolution: getResolutionLabel(is4k),
              })}
            </p>
          ) : (
            <p className="text-sm text-gray-300">
              {intl.formatMessage(messages.blockedOppositeResolutionMessage, {
                seasonCount: oppositeResolutionAvailableSeasons.length,
                seasonList: formatSeasonList(
                  oppositeResolutionAvailableSeasons
                ),
                conflictDescription: oppositeResolutionConflict
                  ? getConflictDescription(oppositeResolutionConflict)
                  : '',
                existingResolution: getResolutionLabel(!is4k),
                requestedResolution: getResolutionLabel(is4k),
              })}
            </p>
          )}
        </Modal>
      )}
    </>
  );
};

export default TvRequestModal;
