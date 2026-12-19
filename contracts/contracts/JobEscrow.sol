// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @title JobEscrow
/// @notice Isolated per-job native MON escrow contract deployed by Tik.
/// Holds native MON for a single job so parallel jobs never contend on shared storage slots.
/// Routes a 5% platform fee (`feeBps`) on payouts to `feeRecipient` (0% fee on employer refunds).
/// Tik itself never holds user funds.
contract JobEscrow {
    /// @dev MIP-8 friendly packing: receiver (20B) + amount (12B) = 1 slot (32B);
    /// released (1B) + disputed (1B) + resolved (1B) = 1 slot.
    struct Milestone {
        address receiver;
        uint96 amount;
        bool released;
        bool disputed;
        bool resolved;
        string label;
    }

    address public immutable controller;
    address public immutable client;
    address public immutable arbiter;
    address public immutable feeRecipient;
    uint16 public immutable feeBps;
    uint256 public immutable jobId;
    uint96 public immutable totalAmount;

    bool public funded;
    Milestone[] private _milestones;

    event EscrowFunded(uint256 indexed jobId, address indexed from, uint256 amount);
    event MilestoneReleased(
        uint256 indexed jobId,
        uint256 indexed milestoneIndex,
        address indexed receiver,
        uint96 netAmount,
        uint96 feeAmount
    );
    event MilestoneDisputed(uint256 indexed jobId, uint256 indexed milestoneIndex, address indexed receiver, uint96 amount);
    event DisputeResolved(uint256 indexed jobId, uint256 indexed milestoneIndex, address indexed recipient, uint96 amount);

    error OnlyController();
    error OnlyArbiter();
    error AlreadyFunded();
    error NotFunded();
    error InvalidMilestone();
    error AlreadySettled();
    error NotDisputed();
    error InvalidRecipient();
    error InvalidAmount();
    error TransferFailed();

    modifier onlyController() {
        if (msg.sender != controller) revert OnlyController();
        _;
    }

    constructor(
        address controller_,
        address client_,
        address arbiter_,
        address feeRecipient_,
        uint16 feeBps_,
        uint256 jobId_,
        uint96 totalAmount_,
        address[] memory receivers,
        uint96[] memory amounts,
        string[] memory labels
    ) {
        controller = controller_;
        client = client_;
        arbiter = arbiter_;
        feeRecipient = feeRecipient_;
        feeBps = feeBps_;
        jobId = jobId_;
        totalAmount = totalAmount_;

        uint256 len = receivers.length;
        for (uint256 i = 0; i < len; ) {
            _milestones.push(
                Milestone({
                    receiver: receivers[i],
                    amount: amounts[i],
                    released: false,
                    disputed: false,
                    resolved: false,
                    label: labels[i]
                })
            );
            unchecked {
                ++i;
            }
        }
    }

    function fund() external payable onlyController {
        if (funded) revert AlreadyFunded();
        if (msg.value != totalAmount) revert InvalidAmount();
        funded = true;
        emit EscrowFunded(jobId, client, msg.value);
    }

    function release(uint256 milestoneIndex) external onlyController returns (uint96 netAmount, uint96 feeAmount) {
        if (!funded) revert NotFunded();
        if (milestoneIndex >= _milestones.length) revert InvalidMilestone();
        Milestone storage m = _milestones[milestoneIndex];
        if (m.released || m.disputed) revert AlreadySettled();

        feeAmount = (feeRecipient != address(0) && feeBps > 0)
            ? uint96((uint256(m.amount) * feeBps) / 10_000)
            : 0;
        netAmount = m.amount - feeAmount;

        m.released = true;
        (bool ok, ) = payable(m.receiver).call{value: netAmount}("");
        if (!ok) revert TransferFailed();
        if (feeAmount > 0) {
            (bool feeOk, ) = payable(feeRecipient).call{value: feeAmount}("");
            if (!feeOk) revert TransferFailed();
        }
        emit MilestoneReleased(jobId, milestoneIndex, m.receiver, netAmount, feeAmount);
    }

    function dispute(uint256 milestoneIndex) external onlyController {
        if (!funded) revert NotFunded();
        if (milestoneIndex >= _milestones.length) revert InvalidMilestone();
        Milestone storage m = _milestones[milestoneIndex];
        if (m.released || m.disputed) revert AlreadySettled();

        m.disputed = true;
        emit MilestoneDisputed(jobId, milestoneIndex, m.receiver, m.amount);
    }

    /// @notice Arbiter resolves a disputed milestone by sending funds either back to client (0% fee)
    /// or to the stakeholder (minus platform fee).
    function resolveDispute(uint256 milestoneIndex, address recipient) external {
        if (msg.sender != arbiter) revert OnlyArbiter();
        if (milestoneIndex >= _milestones.length) revert InvalidMilestone();
        Milestone storage m = _milestones[milestoneIndex];
        if (!m.disputed || m.resolved || m.released) revert NotDisputed();
        if (recipient != client && recipient != m.receiver) revert InvalidRecipient();

        m.resolved = true;
        if (recipient == client) {
            (bool ok, ) = payable(recipient).call{value: m.amount}("");
            if (!ok) revert TransferFailed();
            emit DisputeResolved(jobId, milestoneIndex, recipient, m.amount);
        } else {
            uint96 feeAmount = (feeRecipient != address(0) && feeBps > 0)
                ? uint96((uint256(m.amount) * feeBps) / 10_000)
                : 0;
            uint96 netAmount = m.amount - feeAmount;
            (bool ok, ) = payable(recipient).call{value: netAmount}("");
            if (!ok) revert TransferFailed();
            if (feeAmount > 0) {
                (bool feeOk, ) = payable(feeRecipient).call{value: feeAmount}("");
                if (!feeOk) revert TransferFailed();
            }
            emit DisputeResolved(jobId, milestoneIndex, recipient, netAmount);
        }
    }

    function getMilestones() external view returns (Milestone[] memory) {
        return _milestones;
    }

    function milestoneCount() external view returns (uint256) {
        return _milestones.length;
    }
}
