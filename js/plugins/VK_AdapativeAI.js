//=============================================================================
// VK_AdaptiveAI.js
// Veiled Kingdom - Adaptive Enemy AI Plugin
// For RPG Maker MZ
// v3.1 - Counter injected at startAction so VisuStella BattleCore /
//        Battle AI can no longer override it.
//=============================================================================

/*:
 * @target MZ
 * @plugindesc [v3.1] Adaptive Enemy AI - counters when the SAME skill is used
 * too many times in a row. Injects at startAction so BattleCore can't override.
 * @author Veiled Kingdom Dev
 *
 * @param RepeatThreshold
 * @text Repeat Threshold
 * @desc How many times the SAME skill in a row before the enemy counters.
 * @type number
 * @default 2
 *
 * @param Cooldown
 * @text Adapt Cooldown (turns)
 * @desc Turns the enemy waits before it can counter again. 0 = no cooldown.
 * @type number
 * @default 1
 *
 * @param ShowTauntMessage
 * @text Show Taunt Message
 * @desc Show a battle log message when the enemy adapts?
 * @type boolean
 * @default true
 *
 * @param DefaultCounterSkill
 * @text Default Counter Skill ID
 * @desc Fallback counter skill if an enemy has no <AdaptiveAI> notetag.
 * @type number
 * @default 20
 *
 * @param CounterDamageBonus
 * @text Counter Damage Bonus %
 * @desc Extra damage % the counter deals (makes spamming hurt). 100 = +100%.
 * @type number
 * @default 50
 *
 * @help
 * ============================================================
 * VK_AdaptiveAI v3.1  (VisuStella BattleCore / Battle AI safe)
 * ============================================================
 *
 * Tracks the SAME skill used consecutively by each party member.
 * If a member uses the SAME skill RepeatThreshold times IN A ROW,
 * the next enemy to act COUNTERS with its own unique skill - and that
 * counter hits harder (CounterDamageBonus) so spamming is punished.
 *
 * Using a DIFFERENT skill resets that member's streak, so players are
 * rewarded for varying their moves.
 *
 * ------------------------------------------------------------
 * WHY v3.1 (the BattleCore fix)
 * ------------------------------------------------------------
 * v3.0 injected the counter inside Game_Enemy.makeActions by doing
 * `this._actions = [counter]`. That happens too early in the turn:
 *   - VisuStella's Battle AI (VisuMZ_3_BattleAI) re-runs makeActions at
 *     a higher tier and re-picks the enemy's action, wiping the counter.
 *   - BattleCore reads the action it actually executes from
 *     subject.currentAction() inside BattleManager.startAction, NOT from
 *     whatever was stuffed into _actions earlier.
 *
 * v3.1 stops fighting makeActions. It aliases BattleManager.startAction
 * and swaps the enemy's LIVE current action in place, right before
 * BattleCore reads it. Because this plugin loads AFTER BattleCore, this
 * alias runs first and BattleCore picks up the swapped skill + target.
 *
 * >>> LOAD ORDER: keep VK_AdaptiveAI.js BELOW all VisuStella plugins
 *     (BattleCore, Battle AI, ATB/CTB, etc.) in the Plugin Manager. <<<
 *
 * ------------------------------------------------------------
 * Enemy Notetags (Database -> Enemies -> Note box):
 * ------------------------------------------------------------
 * Type each on its OWN LINE (press Enter), lowercase keys:
 *
 *   <AdaptiveAI>
 *   counterSkill: 23
 *   taunt: My venom never misses!
 *   </AdaptiveAI>
 *
 * Suggested per-enemy counters (from your skill list):
 *   Goblin -> counterSkill: 20  (Bodyslam)
 *   Gnome  -> counterSkill: 23  (Venom  - poison punishment!)
 *   Crow   -> counterSkill: 27  (Eye Poke - blind!)
 *   Aldric -> counterSkill: 40  (Tsunami)
 *
 * TIP: Counters that apply a STATE (Venom=poison, Blind, etc.) punish
 * spamming with an ONGOING consequence, which most strongly pushes
 * players to vary their skills.
 * ============================================================
 */

(() => {
    'use strict';

    const pluginName = "VK_AdaptiveAI";
    const params = PluginManager.parameters(pluginName);
    const REPEAT_THRESHOLD = parseInt(params['RepeatThreshold'])     || 2;
    const COOLDOWN_RAW     = parseInt(params['Cooldown']);
    const COOLDOWN         = isNaN(COOLDOWN_RAW) ? 1 : COOLDOWN_RAW;
    const SHOW_TAUNT       = params['ShowTauntMessage'] !== 'false';
    const DEFAULT_COUNTER  = parseInt(params['DefaultCounterSkill'])  || 20;
    const DMG_BONUS        = (parseInt(params['CounterDamageBonus']) || 0) / 100;

    //=========================================================
    // INIT HISTORY AT BATTLE START
    // Track each actor's LAST skill and a consecutive STREAK.
    //=========================================================
    const _BattleManager_startBattle = BattleManager.startBattle;
    BattleManager.startBattle = function() {
        _BattleManager_startBattle.call(this);
        this._vkInitHistory();
    };

    BattleManager._vkInitHistory = function() {
        $gameTemp._vkStreak = {};        // { actorId: { lastSkill, streak } }
        $gameTemp._vkAdaptCooldown = 0;
        $gameTemp._vkPendingTaunt = null;
        $gameTemp._vkCounterActive = false;
    };

    //=========================================================
    // PER-TURN COOLDOWN TICK
    // (decrement once per turn instead of inside makeActions)
    //=========================================================
    const _BattleManager_startTurn = BattleManager.startTurn;
    BattleManager.startTurn = function() {
        if ($gameTemp._vkAdaptCooldown > 0) {
            $gameTemp._vkAdaptCooldown--;
        }
        _BattleManager_startTurn.call(this);
    };

    //=========================================================
    // RECORD PLAYER ACTION - consecutive same-skill streak
    // Also clears the counter-damage flag after an enemy acts.
    //=========================================================
    const _BattleManager_endAction = BattleManager.endAction;
    BattleManager.endAction = function() {
        if (this._subject && this._subject.isActor()) {
            VK_AdaptiveAI.recordAction(this._subject, this._action);
        }
        if (this._subject && this._subject.isEnemy()) {
            $gameTemp._vkCounterActive = false;
        }
        _BattleManager_endAction.call(this);
    };

    //=========================================================
    // INJECT COUNTER AT THE REAL CHOKEPOINT
    // startAction is where BattleCore reads subject.currentAction()
    // to execute it. We swap that LIVE action in place, before
    // BattleCore's aliased startAction runs.
    //=========================================================
    const _BattleManager_startAction = BattleManager.startAction;
    BattleManager.startAction = function() {
        VK_AdaptiveAI.maybeInjectCounter(this._subject);
        _BattleManager_startAction.call(this);
    };

    //=========================================================
    // PUNISHMENT: counter hits harder
    //=========================================================
    const _Game_Action_makeDamageValue = Game_Action.prototype.makeDamageValue;
    Game_Action.prototype.makeDamageValue = function(target, critical) {
        let value = _Game_Action_makeDamageValue.call(this, target, critical);
        if (this.subject() && this.subject().isEnemy() && $gameTemp._vkCounterActive) {
            value = Math.round(value * (1 + DMG_BONUS));
        }
        return value;
    };

    //=========================================================
    // SHOW TAUNT MESSAGE
    //=========================================================
    const _Window_BattleLog_startAction =
        Window_BattleLog.prototype.startAction;
    Window_BattleLog.prototype.startAction =
        function(subject, action, targets) {
        if (subject && subject.isEnemy() && $gameTemp._vkPendingTaunt) {
            this.push('addText', $gameTemp._vkPendingTaunt);
            this.push('wait');
            $gameTemp._vkPendingTaunt = null;
        }
        _Window_BattleLog_startAction.call(this, subject, action, targets);
    };

    //=========================================================
    // RESET ON BATTLE END
    //=========================================================
    const _BattleManager_endBattle = BattleManager.endBattle;
    BattleManager.endBattle = function(result) {
        _BattleManager_endBattle.call(this, result);
        BattleManager._vkInitHistory();
    };

    //=========================================================
    // CORE NAMESPACE
    //=========================================================
    window.VK_AdaptiveAI = {

        recordAction(actor, action) {
            if (!action) return;
            if (!(action.isSkill() || action.isAttack())) return;
            if (!$gameTemp._vkStreak) return;

            const id = actor.actorId();
            const skillId = action.isAttack() ? 1 : action.item().id;

            if (!$gameTemp._vkStreak[id]) {
                $gameTemp._vkStreak[id] = { lastSkill: null, streak: 0 };
            }
            const rec = $gameTemp._vkStreak[id];

            if (rec.lastSkill === skillId) {
                rec.streak += 1;          // same skill again
            } else {
                rec.lastSkill = skillId;  // switched -> reset streak
                rec.streak = 1;
            }
        },

        // Called for the acting subject right before BattleCore executes it.
        maybeInjectCounter(subject) {
            $gameTemp._vkCounterActive = false;
            if (!subject || !subject.isEnemy()) return;
            if (!$gameTemp._vkStreak) return;
            if ($gameTemp._vkAdaptCooldown > 0) return;

            const detected = this.detectPattern();
            if (!detected) return;

            const action = subject.currentAction();
            if (!action) return;   // enemy somehow has no action queued

            const config = this.parseEnemyNotes(subject);
            const counterSkillId = config.counterSkill || DEFAULT_COUNTER;
            if (!$dataSkills[counterSkillId]) return;  // skip invalid skill IDs

            // Swap the LIVE action in place so BattleCore reads the counter.
            action.setSkill(counterSkillId);
            action.setTarget(this.pickTargetIndex(detected.actorId));

            if (SHOW_TAUNT) {
                const msg = config.taunt || "I've learned your pattern!";
                $gameTemp._vkPendingTaunt = subject.name() + ": " + msg;
            }

            $gameTemp._vkCounterActive = true;

            // Reset the spammer's streak so other enemies this turn don't
            // all pile on, and start the cooldown.
            if ($gameTemp._vkStreak[detected.actorId]) {
                $gameTemp._vkStreak[detected.actorId].streak = 0;
            }
            $gameTemp._vkAdaptCooldown = COOLDOWN;
        },

        detectPattern() {
            const all = $gameTemp._vkStreak || {};
            for (const actorId of Object.keys(all)) {
                const rec = all[actorId];
                if (rec && rec.streak >= REPEAT_THRESHOLD) {
                    return {
                        skillId: rec.lastSkill,
                        streak: rec.streak,
                        actorId: parseInt(actorId)
                    };
                }
            }
            return null;
        },

        pickTargetIndex(actorId) {
            const members = $gameParty.battleMembers();
            for (let i = 0; i < members.length; i++) {
                if (members[i].actorId() === actorId && members[i].isAlive()) {
                    return i;
                }
            }
            for (let i = 0; i < members.length; i++) {
                if (members[i].isAlive()) return i;
            }
            return 0;
        },

        parseEnemyNotes(enemy) {
            const config = { counterSkill: null, taunt: null };
            const notedata = enemy.enemy().note;
            const match = notedata.match(/<AdaptiveAI>([\s\S]*?)<\/AdaptiveAI>/i);
            if (!match) return config;

            const block = match[1];
            const skillMatch = block.match(/counterSkill:\s*(\d+)/i);
            if (skillMatch) config.counterSkill = parseInt(skillMatch[1]);
            const tauntMatch = block.match(/taunt:\s*(.+)/i);
            if (tauntMatch) config.taunt = tauntMatch[1].trim();
            return config;
        }
    };

})();