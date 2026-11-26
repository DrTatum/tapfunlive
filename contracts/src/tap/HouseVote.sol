// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

interface IHouseVaultFactoryV {
    function isVault(address vault) external view returns (bool);
    function registerVote() external;
}

interface IHouseVaultFund {
    function fund() external payable;
}

/// @title HouseVote
/// @notice Decides how the House's buyback money is split between Tap Fun Live tokens, one week at a time.
///
///         - The House (or anyone) deposits BNB into the current week's pot.
///         - Anyone votes for a token's House Vault by sending BNB with the vote. The vote's BNB goes straight
///           into that token's buybacks, so votes cost real money and always buy the token they back.
///         - When the week ends, its pot is split across the tokens in proportion to their votes and sent to
///           their vaults. A week with no votes rolls its pot into the next week.
contract HouseVote {
    uint256 public constant EPOCH = 7 days;
    uint256 public constant MIN_VOTE = 0.001 ether;

    IHouseVaultFactoryV public immutable vaultFactory;
    uint256 public immutable start;

    mapping(uint256 epoch => uint256) public pot;
    mapping(uint256 epoch => uint256) public totalVotes;
    mapping(uint256 epoch => mapping(address vault => uint256)) public votes;
    mapping(uint256 epoch => mapping(address voter => mapping(address vault => uint256))) public votesBy;
    mapping(uint256 epoch => address[]) internal _voted;
    mapping(uint256 epoch => mapping(address vault => bool)) public paid;
    mapping(uint256 epoch => bool) public rolled;
    uint256 private _lock;

    event Deposited(uint256 indexed epoch, address indexed from, uint256 amount);
    event Voted(uint256 indexed epoch, address indexed voter, address indexed vault, uint256 amount);
    event Paid(uint256 indexed epoch, address indexed vault, uint256 amount);
    event RolledOver(uint256 indexed from, uint256 indexed to, uint256 amount);

    error NotAVault();
    error VoteTooSmall();
    error EpochNotOver();
    error AlreadyPaid();
    error NothingToPay();
    error HasVotes();
    error Locked();

    modifier nonReentrant() {
        if (_lock == 1) revert Locked();
        _lock = 1;
        _;
        _lock = 0;
    }

    constructor(address vaultFactory_) {
        vaultFactory = IHouseVaultFactoryV(vaultFactory_);
        start = block.timestamp;
        vaultFactory.registerVote();
    }

    function epoch() public view returns (uint256) {
        return (block.timestamp - start) / EPOCH;
    }

    function epochEnd(uint256 e) public view returns (uint256) {
        return start + (e + 1) * EPOCH;
    }

    /// @notice Add BNB to this week's pot.
    function deposit() public payable {
        uint256 e = epoch();
        pot[e] += msg.value;
        emit Deposited(e, msg.sender, msg.value);
    }

    receive() external payable {
        deposit();
    }

    /// @notice Vote for a token's House Vault this week. The BNB sent is the vote, and it goes straight into that
    ///         token's buybacks.
    function vote(address vault) external payable nonReentrant {
        if (!vaultFactory.isVault(vault)) revert NotAVault();
        if (msg.value < MIN_VOTE) revert VoteTooSmall();
        uint256 e = epoch();
        if (votes[e][vault] == 0) _voted[e].push(vault);
        votes[e][vault] += msg.value;
        totalVotes[e] += msg.value;
        votesBy[e][msg.sender][vault] += msg.value;
        emit Voted(e, msg.sender, vault, msg.value);
        IHouseVaultFund(vault).fund{value: msg.value}();
    }

    /// @notice Pay a finished week's share of the pot to one vault. Anyone may call it.
    function payout(uint256 e, address vault) public nonReentrant returns (uint256 amount) {
        if (e >= epoch()) revert EpochNotOver();
        if (paid[e][vault]) revert AlreadyPaid();
        uint256 v = votes[e][vault];
        if (v == 0 || pot[e] == 0) revert NothingToPay();
        paid[e][vault] = true;
        amount = (pot[e] * v) / totalVotes[e];
        emit Paid(e, vault, amount);
        IHouseVaultFund(vault).fund{value: amount}();
    }

    /// @notice Pay every vault voted for in a finished week.
    function payoutAll(uint256 e) external {
        address[] memory list = _voted[e];
        for (uint256 i; i < list.length; ++i) {
            if (!paid[e][list[i]]) payout(e, list[i]);
        }
    }

    /// @notice Move a finished week's pot to the current week when nobody voted.
    function rollover(uint256 e) external {
        if (e >= epoch()) revert EpochNotOver();
        if (totalVotes[e] != 0) revert HasVotes();
        uint256 amount = pot[e];
        if (amount == 0 || rolled[e]) revert NothingToPay();
        rolled[e] = true;
        pot[e] = 0;
        uint256 now_ = epoch();
        pot[now_] += amount;
        emit RolledOver(e, now_, amount);
    }

    /// @notice A week's standings: every vault voted for and its votes.
    function standings(uint256 e) external view returns (address[] memory vaults, uint256[] memory v) {
        vaults = _voted[e];
        v = new uint256[](vaults.length);
        for (uint256 i; i < vaults.length; ++i) {
            v[i] = votes[e][vaults[i]];
        }
    }
}
