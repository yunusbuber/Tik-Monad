// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {JobEscrow} from "./JobEscrow.sol";

/// @title Tik
/// @notice Short-term gig payment splitting on Monad with per-job isolated escrows,
/// worker-signed shares, on-site code/QR verification, and atomic single-tx settlement.
/// @dev Uses pure msg.sender authentication (no hard-coded ecrecover) for smart-account / PQ readiness.
/// MIP-8 friendly struct packing minimizes contiguous storage slot reads.
contract Tik {
    enum JobStatus {
        PendingApproval,
        Approved,
        Funded,
        Completed,
        Refunded
    }

    uint64 public constant PRESENCE_WINDOW_SECS = 15 * 60;
    uint256 public constant CODE_ARRIVAL = 0;
    uint256 public constant CODE_FINAL = 1;
    uint256 public constant CODES = 2;
    uint8 public constant ALERT_REPORTED_ABSENT = 1;
    uint8 public constant ALERT_LEFT_AREA = 2;
    uint256 public constant MAX_STAKEHOLDERS = 50;
    uint16 public constant FEE_BPS = 500; // 5.00% hard-capped platform commission on payouts

    address public owner;
    address public feeRecipient;

    struct ShareInput {
        address account;
        uint16 shareBps; // 100% = 10_000
    }

    /// @dev Packed into 2 slots:
    /// Slot 0: account (20B) + shareBps (2B) + accepted (1B) + arrived (1B) + released (1B) + disputed (1B) + checks (4B) = 30B
    /// Slot 1: amount (12B) + paid (12B) = 24B
    struct Stakeholder {
        address account;
        uint16 shareBps;
        bool accepted;
        bool arrived;
        bool released;
        bool disputed;
        uint32 checks;
        uint96 amount;
        uint96 paid;
    }

    /// @dev Packed into 2 slots:
    /// Slot 0: worker (20B) + distanceM (4B) + timestamp (8B) = 32B
    /// Slot 1: readingHash (32B)
    struct LocationProof {
        address worker;
        uint32 distanceM;
        uint64 timestamp;
        bytes32 readingHash;
    }

    /// @dev Packed into 1 slot: worker (20B) + kind (1B) + distanceM (4B) + timestamp (7B/8B -> uint64 makes 33B so timestamp uses slot 1 if >5B; uint40 is good until year 36,812).
    /// Using uint40 timestamp keeps Alert in exactly 1 storage slot (20 + 1 + 4 + 5 = 30B)!
    struct Alert {
        address worker;
        uint8 kind;
        uint32 distanceM;
        uint40 timestamp;
    }

    struct JobTermsInput {
        address client;
        address arbiter;
        uint96 totalAmount;
        ShareInput[] shares;
        uint64 deadline;
        uint64 workStart;
        uint64 workEnd;
        int32 venueLatE6;
        int32 venueLngE6;
        uint32 radiusM;
    }

    struct JobTermsView {
        address client;
        address arbiter;
        uint96 totalAmount;
        uint64 deadline;
        uint64 workStart;
        uint64 workEnd;
        int32 venueLatE6;
        int32 venueLngE6;
        uint32 radiusM;
    }

    struct JobView {
        uint256 id;
        address contractor;
        address escrow;
        JobStatus status;
        bool clientRefundApproved;
        bool contractorRefundApproved;
        JobTermsView terms;
        Stakeholder[] stakeholders;
        bytes32[] commitments;
        LocationProof[] locations;
        Alert[] alerts;
    }

    struct JobStorage {
        uint256 id;
        address contractor;
        address escrow;
        JobStatus status;
        bool clientRefundApproved;
        bool contractorRefundApproved;
        address client;
        address arbiter;
        uint96 totalAmount;
        uint64 deadline;
        uint64 workStart;
        uint64 workEnd;
        int32 venueLatE6;
        int32 venueLngE6;
        uint32 radiusM;
        Stakeholder[] stakeholders;
        bytes32[] commitments;
        LocationProof[] locations;
        Alert[] alerts;
    }

    uint256 public jobCount;
    mapping(uint256 => JobStorage) private _jobs;

    event JobCreated(uint256 indexed jobId, address indexed contractor, address escrow, uint96 totalAmount);
    event JobAccepted(uint256 indexed jobId, address indexed worker);
    event JobFunded(uint256 indexed jobId, uint96 amount);
    event CodesSet(uint256 indexed jobId, address indexed contractor);
    event CheckedIn(uint256 indexed jobId, address indexed worker, bool byArbiter);
    event PresenceChecked(uint256 indexed jobId, address indexed worker, bool present);
    event PaymentReleased(uint256 indexed jobId, address indexed worker, uint96 amount, uint96 fee, bool byArbiter);
    event LocationSubmitted(uint256 indexed jobId, address indexed worker, uint32 distanceM);
    event AlertRaised(uint256 indexed jobId, address indexed worker, uint8 kind, uint32 distanceM);
    event RefundRequested(uint256 indexed jobId, address indexed by);
    event JobClosed(uint256 indexed jobId, JobStatus status, uint96 disputedAmount);
    event FeeRecipientUpdated(address indexed feeRecipient);
    event OwnershipTransferred(address indexed previousOwner, address indexed newOwner);

    error JobNotFound();
    error InvalidShares();
    error NotAllAccepted();
    error Unauthorized();
    error InvalidStatus();
    error InvalidAmount();
    error NotStakeholder();
    error DuplicateStakeholder();
    error InvalidDeadline();
    error DeadlineNotReached();
    error AlreadyArrived();
    error InvalidArbiter();
    error InvalidCommitments();
    error InvalidCode();
    error AlreadyReleased();
    error TooManyStakeholders();
    error CodesNotSet();
    error PresenceWindowClosed();
    error InvalidWorkHours();
    error InvalidFeeRecipient();

    constructor(address feeRecipient_) {
        if (feeRecipient_ == address(0)) revert InvalidFeeRecipient();
        owner = msg.sender;
        feeRecipient = feeRecipient_;
    }

    function setFeeRecipient(address next) external {
        if (msg.sender != owner) revert Unauthorized();
        if (next == address(0)) revert InvalidFeeRecipient();
        feeRecipient = next;
        emit FeeRecipientUpdated(next);
    }

    function transferOwnership(address next) external {
        if (msg.sender != owner) revert Unauthorized();
        if (next == address(0)) revert InvalidFeeRecipient();
        address prev = owner;
        owner = next;
        emit OwnershipTransferred(prev, next);
    }

    /// @notice Creates a job and deploys its own isolated JobEscrow contract.
    function createJob(JobTermsInput calldata terms) external returns (uint256 jobId) {
        address contractor = msg.sender;

        if (terms.totalAmount == 0) revert InvalidAmount();
        if (terms.deadline <= block.timestamp) revert InvalidDeadline();
        if (terms.workStart >= terms.workEnd || terms.workEnd <= block.timestamp || terms.workEnd > terms.deadline) {
            revert InvalidWorkHours();
        }
        uint256 len = terms.shares.length;
        if (len == 0) revert InvalidShares();
        if (len > MAX_STAKEHOLDERS) revert TooManyStakeholders();
        if (terms.arbiter == address(0) || terms.client == address(0)) {
            revert InvalidArbiter();
        }
        if (terms.arbiter == terms.client || terms.arbiter == contractor || terms.client == contractor) {
            revert InvalidArbiter();
        }

        uint256 totalBps = 0;
        bool hasContractor = false;
        uint256 sharesSum = 0;

        for (uint256 i = 0; i < len; ) {
            ShareInput calldata s = terms.shares[i];
            if (s.account == address(0) || s.shareBps == 0) revert InvalidShares();
            if (s.account == terms.arbiter || s.account == terms.client) revert InvalidArbiter();
            if (s.account == contractor) hasContractor = true;
            for (uint256 j = 0; j < i; ) {
                if (terms.shares[j].account == s.account) revert DuplicateStakeholder();
                unchecked {
                    ++j;
                }
            }
            totalBps += s.shareBps;
            sharesSum += (uint256(terms.totalAmount) * s.shareBps) / 10_000;
            unchecked {
                ++i;
            }
        }
        if (totalBps != 10_000) revert InvalidShares();

        uint96 dust = uint96(uint256(terms.totalAmount) - sharesSum);

        jobId = ++jobCount;
        JobStorage storage job = _jobs[jobId];
        job.id = jobId;
        job.contractor = contractor;
        job.client = terms.client;
        job.arbiter = terms.arbiter;
        job.totalAmount = terms.totalAmount;
        job.deadline = terms.deadline;
        job.workStart = terms.workStart;
        job.workEnd = terms.workEnd;
        job.venueLatE6 = terms.venueLatE6;
        job.venueLngE6 = terms.venueLngE6;
        job.radiusM = terms.radiusM;

        address[] memory receivers = new address[](len);
        uint96[] memory amounts = new uint96[](len);
        string[] memory labels = new string[](len);

        bool allAccepted = true;
        for (uint256 i = 0; i < len; ) {
            ShareInput calldata s = terms.shares[i];
            bool isCont = s.account == contractor;
            uint96 rowDust = (isCont || (!hasContractor && i == 0)) ? dust : 0;
            uint96 amt = uint96((uint256(terms.totalAmount) * s.shareBps) / 10_000) + rowDust;
            if (amt == 0) revert InvalidAmount();

            bool accepted = isCont;
            if (!accepted) allAccepted = false;

            receivers[i] = s.account;
            amounts[i] = amt;
            labels[i] = isCont ? "contractor" : "worker";

            job.stakeholders.push(
                Stakeholder({
                    account: s.account,
                    shareBps: s.shareBps,
                    accepted: accepted,
                    arrived: false,
                    released: false,
                    disputed: false,
                    checks: 0,
                    amount: amt,
                    paid: 0
                })
            );
            unchecked {
                ++i;
            }
        }

        JobEscrow escrow = new JobEscrow(
            address(this),
            terms.client,
            terms.arbiter,
            feeRecipient,
            FEE_BPS,
            jobId,
            terms.totalAmount,
            receivers,
            amounts,
            labels
        );

        job.escrow = address(escrow);
        job.status = allAccepted ? JobStatus.Approved : JobStatus.PendingApproval;

        emit JobCreated(jobId, contractor, address(escrow), terms.totalAmount);
    }

    /// @notice Worker explicitly accepts their share and the job terms with their own wallet.
    function acceptJob(uint256 jobId) external {
        JobStorage storage job = _loadJob(jobId);
        if (job.status != JobStatus.PendingApproval) revert InvalidStatus();

        uint256 idx = _findStakeholder(job, msg.sender);
        job.stakeholders[idx].accepted = true;

        bool allAccepted = true;
        uint256 len = job.stakeholders.length;
        for (uint256 i = 0; i < len; ) {
            if (!job.stakeholders[i].accepted) {
                allAccepted = false;
                break;
            }
            unchecked {
                ++i;
            }
        }
        if (allAccepted) {
            job.status = JobStatus.Approved;
        }

        emit JobAccepted(jobId, msg.sender);
    }

    /// @notice Employer locks the full job amount (native MON) inside the job's isolated JobEscrow.
    /// Reverts with NotAllAccepted if any worker has not yet signed off on their share.
    function deposit(uint256 jobId) external payable {
        JobStorage storage job = _loadJob(jobId);
        if (msg.sender != job.client) revert Unauthorized();
        if (job.status == JobStatus.PendingApproval) revert NotAllAccepted();
        if (job.status != JobStatus.Approved) revert InvalidStatus();
        if (msg.value != job.totalAmount) revert InvalidAmount();

        job.status = JobStatus.Funded;
        JobEscrow(job.escrow).fund{value: msg.value}();

        emit JobFunded(jobId, job.totalAmount);
    }

    /// @notice Contractor writes sha256 commitments for each stakeholder's Code 1 and end-of-day QR secret.
    /// Can be re-issued if the contractor switches devices; already-paid shares are unaffected.
    function setCodes(uint256 jobId, bytes32[] calldata commitments) external {
        JobStorage storage job = _loadJob(jobId);
        if (msg.sender != job.contractor) revert Unauthorized();
        if (job.status != JobStatus.Approved && job.status != JobStatus.Funded) revert InvalidStatus();
        if (commitments.length != job.stakeholders.length * CODES) revert InvalidCommitments();

        delete job.commitments;
        uint256 len = commitments.length;
        for (uint256 i = 0; i < len; ) {
            job.commitments.push(commitments[i]);
            unchecked {
                ++i;
            }
        }

        emit CodesSet(jobId, msg.sender);
    }

    /// @notice Code 1 · on-site check-in. Records arrival on-chain without moving any money.
    function checkIn(uint256 jobId, bytes calldata code) external {
        JobStorage storage job = _loadJob(jobId);
        if (job.status != JobStatus.Funded) revert InvalidStatus();

        uint256 idx = _findStakeholder(job, msg.sender);
        Stakeholder storage s = job.stakeholders[idx];
        if (s.account == job.contractor) revert NotStakeholder();
        if (s.arrived) revert AlreadyArrived();
        _verifyCode(job, idx, CODE_ARRIVAL, code);

        s.arrived = true;
        emit CheckedIn(jobId, msg.sender, false);
    }

    /// @notice End-of-day QR · verifies the 32-byte secret and releases the full share immediately.
    function claim(uint256 jobId, bytes calldata code) external returns (uint96 amount) {
        JobStorage storage job = _loadJob(jobId);
        if (job.status != JobStatus.Funded) revert InvalidStatus();

        uint256 idx = _findStakeholder(job, msg.sender);
        _verifyCode(job, idx, CODE_FINAL, code);

        Stakeholder storage s = job.stakeholders[idx];
        if (!s.arrived && s.account != job.contractor) {
            s.arrived = true;
        }
        amount = _releaseStakeholder(job, idx, false);
    }

    /// @notice Code 2 roll-call window: midpoint of [workStart, workEnd] for 15 minutes.
    function presenceWindow(uint64 workStart, uint64 workEnd) public pure returns (uint64 fromTs, uint64 toTs) {
        uint64 mid = workStart + (workEnd - workStart) / 2;
        return (mid, mid + PRESENCE_WINDOW_SECS);
    }

    /// @notice Code 2 · single-worker presence check. Moves no money.
    function confirmPresence(uint256 jobId, address worker, bool present) external {
        JobStorage storage job = _loadJob(jobId);
        if (msg.sender != job.contractor) revert Unauthorized();
        if (job.status != JobStatus.Funded) revert InvalidStatus();
        _requirePresenceWindow(job);

        uint256 idx = _findStakeholder(job, worker);
        Stakeholder storage s = job.stakeholders[idx];
        if (s.account == job.contractor) revert NotStakeholder();

        if (present) {
            unchecked {
                s.checks += 1;
            }
        } else {
            job.alerts.push(
                Alert({
                    worker: worker,
                    kind: ALERT_REPORTED_ABSENT,
                    distanceM: 0,
                    timestamp: uint40(block.timestamp)
                })
            );
            emit AlertRaised(jobId, worker, ALERT_REPORTED_ABSENT, 0);
        }

        emit PresenceChecked(jobId, worker, present);
    }

    /// @notice Code 2 · bulk roll call in one transaction. Workers in `absent` get alerted; the rest count as working.
    function confirmPresenceAll(uint256 jobId, address[] calldata absent) external {
        JobStorage storage job = _loadJob(jobId);
        if (msg.sender != job.contractor) revert Unauthorized();
        if (job.status != JobStatus.Funded) revert InvalidStatus();
        _requirePresenceWindow(job);

        uint256 aLen = absent.length;
        for (uint256 i = 0; i < aLen; ) {
            uint256 idx = _findStakeholder(job, absent[i]);
            if (job.stakeholders[idx].account == job.contractor) revert NotStakeholder();
            unchecked {
                ++i;
            }
        }

        uint256 sLen = job.stakeholders.length;
        for (uint256 i = 0; i < sLen; ) {
            Stakeholder storage s = job.stakeholders[i];
            if (s.account == job.contractor || s.released || s.disputed) {
                unchecked {
                    ++i;
                }
                continue;
            }
            bool missing = false;
            for (uint256 j = 0; j < aLen; ) {
                if (absent[j] == s.account) {
                    missing = true;
                    break;
                }
                unchecked {
                    ++j;
                }
            }
            if (missing) {
                job.alerts.push(
                    Alert({
                        worker: s.account,
                        kind: ALERT_REPORTED_ABSENT,
                        distanceM: 0,
                        timestamp: uint40(block.timestamp)
                    })
                );
                emit AlertRaised(jobId, s.account, ALERT_REPORTED_ABSENT, 0);
            } else {
                unchecked {
                    s.checks += 1;
                }
            }
            emit PresenceChecked(jobId, s.account, !missing);
            unchecked {
                ++i;
            }
        }
    }

    /// @notice Records distance to venue + salted hash of the raw GPS reading (raw coords never go on-chain).
    function submitLocation(uint256 jobId, uint32 distanceM, bytes32 readingHash) external {
        JobStorage storage job = _loadJob(jobId);
        if (job.status != JobStatus.Funded && job.status != JobStatus.Approved) revert InvalidStatus();
        _findStakeholder(job, msg.sender);

        job.locations.push(
            LocationProof({
                worker: msg.sender,
                distanceM: distanceM,
                timestamp: uint64(block.timestamp),
                readingHash: readingHash
            })
        );
        if (distanceM > job.radiusM) {
            job.alerts.push(
                Alert({
                    worker: msg.sender,
                    kind: ALERT_LEFT_AREA,
                    distanceM: distanceM,
                    timestamp: uint40(block.timestamp)
                })
            );
            emit AlertRaised(jobId, msg.sender, ALERT_LEFT_AREA, distanceM);
        }

        emit LocationSubmitted(jobId, msg.sender, distanceM);
    }

    /// @notice Arbiter marks a worker as arrived based on location proof (moves no money).
    function arbiterConfirmArrival(uint256 jobId, address worker) external {
        JobStorage storage job = _loadJob(jobId);
        if (msg.sender != job.arbiter) revert Unauthorized();
        if (job.status != JobStatus.Funded) revert InvalidStatus();

        uint256 idx = _findStakeholder(job, worker);
        Stakeholder storage s = job.stakeholders[idx];
        if (s.account == job.contractor) revert NotStakeholder();
        if (s.arrived) revert AlreadyArrived();

        s.arrived = true;
        emit CheckedIn(jobId, worker, true);
    }

    /// @notice Arbiter releases a stakeholder's share directly without waiting for the deadline.
    function arbiterRelease(uint256 jobId, address worker) external returns (uint96 amount) {
        JobStorage storage job = _loadJob(jobId);
        if (msg.sender != job.arbiter) revert Unauthorized();
        if (job.status != JobStatus.Funded) revert InvalidStatus();

        uint256 idx = _findStakeholder(job, worker);
        amount = _releaseStakeholder(job, idx, true);
    }

    /// @notice Employer closes the job and releases all remaining unpaid milestones atomically in ONE transaction.
    function completeAndSplit(uint256 jobId) external {
        JobStorage storage job = _loadJob(jobId);
        if (msg.sender != job.client) revert Unauthorized();
        if (job.status != JobStatus.Funded) revert InvalidStatus();

        JobEscrow escrow = JobEscrow(job.escrow);
        uint256 len = job.stakeholders.length;
        for (uint256 i = 0; i < len; ) {
            Stakeholder storage s = job.stakeholders[i];
            if (!s.released && !s.disputed) {
                s.released = true;
                (uint96 netAmount, uint96 feeAmount) = escrow.release(i);
                s.paid = netAmount;
                emit PaymentReleased(jobId, s.account, netAmount, feeAmount, false);
            }
            unchecked {
                ++i;
            }
        }

        job.status = JobStatus.Completed;
        emit JobClosed(jobId, JobStatus.Completed, 0);
    }

    /// @notice Anyone can trigger settlement after deadline: arrived workers + contractor are paid atomically;
    /// no-shows are moved to dispute so the arbiter can refund them to the employer.
    function releaseAfterDeadline(uint256 jobId) external {
        JobStorage storage job = _loadJob(jobId);
        if (job.status != JobStatus.Funded) revert InvalidStatus();
        if (block.timestamp < job.deadline) revert DeadlineNotReached();

        JobEscrow escrow = JobEscrow(job.escrow);
        uint96 disputedTotal = 0;
        uint256 len = job.stakeholders.length;

        for (uint256 i = 0; i < len; ) {
            Stakeholder storage s = job.stakeholders[i];
            if (!s.released && !s.disputed) {
                if (s.account == job.contractor || s.arrived) {
                    s.released = true;
                    (uint96 netAmount, uint96 feeAmount) = escrow.release(i);
                    s.paid = netAmount;
                    emit PaymentReleased(jobId, s.account, netAmount, feeAmount, false);
                } else {
                    s.disputed = true;
                    disputedTotal += s.amount;
                    escrow.dispute(i);
                }
            }
            unchecked {
                ++i;
            }
        }

        job.status = JobStatus.Completed;
        emit JobClosed(jobId, JobStatus.Completed, disputedTotal);
    }

    /// @notice Two-party mutual cancellation. First call records consent; once both employer and contractor
    /// have called refund(), all unpaid milestones move to dispute while paid shares stay with workers.
    function refund(uint256 jobId) external {
        JobStorage storage job = _loadJob(jobId);
        if (job.status != JobStatus.Funded) revert InvalidStatus();
        if (msg.sender == job.client) {
            job.clientRefundApproved = true;
        } else if (msg.sender == job.contractor) {
            job.contractorRefundApproved = true;
        } else {
            revert Unauthorized();
        }

        emit RefundRequested(jobId, msg.sender);

        if (!job.clientRefundApproved || !job.contractorRefundApproved) {
            return;
        }

        JobEscrow escrow = JobEscrow(job.escrow);
        uint96 disputedTotal = 0;
        uint256 len = job.stakeholders.length;

        for (uint256 i = 0; i < len; ) {
            Stakeholder storage s = job.stakeholders[i];
            if (!s.released && !s.disputed) {
                s.disputed = true;
                disputedTotal += s.amount;
                escrow.dispute(i);
            }
            unchecked {
                ++i;
            }
        }

        job.status = JobStatus.Refunded;
        emit JobClosed(jobId, JobStatus.Refunded, disputedTotal);
    }

    function getJob(uint256 jobId) external view returns (JobView memory) {
        JobStorage storage job = _loadJob(jobId);
        return
            JobView({
                id: job.id,
                contractor: job.contractor,
                escrow: job.escrow,
                status: job.status,
                clientRefundApproved: job.clientRefundApproved,
                contractorRefundApproved: job.contractorRefundApproved,
                terms: JobTermsView({
                    client: job.client,
                    arbiter: job.arbiter,
                    totalAmount: job.totalAmount,
                    deadline: job.deadline,
                    workStart: job.workStart,
                    workEnd: job.workEnd,
                    venueLatE6: job.venueLatE6,
                    venueLngE6: job.venueLngE6,
                    radiusM: job.radiusM
                }),
                stakeholders: job.stakeholders,
                commitments: job.commitments,
                locations: job.locations,
                alerts: job.alerts
            });
    }

    function _loadJob(uint256 jobId) internal view returns (JobStorage storage job) {
        if (jobId == 0 || jobId > jobCount) revert JobNotFound();
        return _jobs[jobId];
    }

    function _findStakeholder(JobStorage storage job, address account) internal view returns (uint256) {
        uint256 len = job.stakeholders.length;
        for (uint256 i = 0; i < len; ) {
            if (job.stakeholders[i].account == account) return i;
            unchecked {
                ++i;
            }
        }
        revert NotStakeholder();
    }

    function _requirePresenceWindow(JobStorage storage job) internal view {
        (uint64 fromTs, uint64 toTs) = presenceWindow(job.workStart, job.workEnd);
        if (block.timestamp < fromTs || block.timestamp >= toTs) {
            revert PresenceWindowClosed();
        }
    }

    function _verifyCode(JobStorage storage job, uint256 idx, uint256 kind, bytes calldata code) internal view {
        if (job.commitments.length == 0) revert CodesNotSet();
        bytes32 expected = job.commitments[idx * CODES + kind];
        if (sha256(code) != expected) revert InvalidCode();
    }

    function _releaseStakeholder(JobStorage storage job, uint256 idx, bool byArbiter) internal returns (uint96 amount) {
        Stakeholder storage s = job.stakeholders[idx];
        if (s.released || s.disputed) revert AlreadyReleased();

        s.released = true;
        (uint96 netAmount, uint96 feeAmount) = JobEscrow(job.escrow).release(idx);
        s.paid = netAmount;
        amount = netAmount;

        emit PaymentReleased(job.id, s.account, netAmount, feeAmount, byArbiter);
    }
}
