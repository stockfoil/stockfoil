// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

/// @title DecisionRegistry
/// @notice Append-only list of rebalances, written by the vault in the same transaction as the trades.
///         Each entry links the executed trades to the hash of the agents' published rationale (e.g. an
///         IPFS CID digest). It proves which text was published for which rebalance; it does not prove
///         the text is why the model acted.
contract DecisionRegistry {
    struct Decision {
        bytes32 rationaleHash;
        uint64 timestamp;
        uint16 turnoverBps;
        uint128 navBefore; // USD, 18 decimals
        uint128 navAfter;
        string uri;
    }

    address public immutable deployer;
    address public vault;
    Decision[] internal _decisions;

    event VaultSet(address vault);
    event DecisionRecorded(
        uint256 indexed id, bytes32 indexed rationaleHash, string uri, uint256 navBefore, uint256 navAfter, uint16 turnoverBps
    );

    error NotVault();
    error VaultAlreadySet();

    constructor() {
        deployer = msg.sender;
    }

    /// One-time wiring; after this only the vault can write.
    function setVault(address v) external {
        if (msg.sender != deployer || vault != address(0)) revert VaultAlreadySet();
        vault = v;
        emit VaultSet(v);
    }

    function record(bytes32 rationaleHash, string calldata uri, uint256 navBefore, uint256 navAfter, uint16 turnoverBps)
        external
        returns (uint256 id)
    {
        if (msg.sender != vault) revert NotVault();
        id = _decisions.length;
        _decisions.push(
            Decision(rationaleHash, uint64(block.timestamp), turnoverBps, uint128(navBefore), uint128(navAfter), uri)
        );
        emit DecisionRecorded(id, rationaleHash, uri, navBefore, navAfter, turnoverBps);
    }

    function count() external view returns (uint256) {
        return _decisions.length;
    }

    function get(uint256 id) external view returns (Decision memory) {
        return _decisions[id];
    }
}
