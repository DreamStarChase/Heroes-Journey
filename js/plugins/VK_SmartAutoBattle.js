//=============================================================================
// VK_SmartAutoBattle.js
// Veiled Kingdom - Smart Auto Battle Plugin
// For RPG Maker MZ
// v1.8 - Adds a Debug Log toggle that prints the heal/attack decision
//        (HP, projected HP, needsHeal, options) to the F8 console.
//=============================================================================

/*:
 * @target MZ
 * @plugindesc [v1.8] Smart Auto Battle - reliable healing (potions/skills),
 * consistent flat HP floor, no double-heal, AdaptiveAI-aware variation.
 * @author Veiled Kingdom Dev
 *
 * @param HealThreshold
 * @text Heal HP Threshold %
 * @desc Fallback ONLY when Heal HP Floor is 0. Heals below this HP%.
 * @type number
 * @min 0
 * @max 100
 * @default 40
 *
 * @param HealHpFlat
 * @text Heal HP Floor (flat)
 * @desc Heal any ally at/below this many HP. When >0 this OVERRIDES the % (one consistent point). e.g. 550.
 * @type number
 * @min 0
 * @default 0
 *
 * @param VaryToAvoidCounter
 * @text Vary To Avoid Counter
 * @desc Avoid repeating a skill that would trigger VK_AdaptiveAI's counter.
 * @type boolean
 * @default true
 *
 * @param PreferSkillsOverAttack
 * @text Prefer Skills Over Attack
 * @desc On a tie, favor a skill over a plain attack for more interesting AI.
 * @type boolean
 * @default true
 *
 * @param HealPreference
 * @text Heal Preference
 * @desc When BOTH a heal skill and a heal item can help, which to favor.
 * @type select
 * @option Best amount (strongest heal)
 * @value amount
 * @option Prefer items (save MP)
 * @value item
 * @option Prefer skills (save potions)
 * @value skill
 * @default amount
 *
 * @param DebugLog
 * @text Debug Log (console)
 * @desc Print each auto-battle decision to the F8 console. Turn OFF for the real build.
 * @type boolean
 * @default false
 *
 * @param NoAutoNotetagInfo
 * @text (Troop Notetag)
 * @desc Put <No Battle Auto> in a boss troop's note to disable smart auto.
 * @default Read the help section
 *
 * @help
 * ============================================================
 * VK_SmartAutoBattle v1.8
 * ============================================================
 *
 * WHAT v1.7 FIXES
 * ------------------------------------------------------------
 * BattleCore has TWO Auto Battle entry points: the PARTY command (which
 * goes through Game_Actor.makeActions) and the PER-ACTOR command (which
 * calls Game_Actor.makeAutoBattleActions directly, bypassing makeActions).
 * v1.6 only hooked makeActions, so the per-actor path fell back to
 * BattleCore's base auto-battle - which never uses items (so no heal) and
 * only looks "varied" because evaluate() scores shift. v1.7 hooks BOTH,
 * with a per-turn stamp so they don't run twice.
 *
 * (Also retained from v1.6: only reads teammates' actions that were
 * re-planned THIS turn, so stale last-turn actions can't block healing.)
 *
 * HEAL TRIGGER (consistent across levels)
 * ------------------------------------------------------------
 * Set Heal HP Floor (HealHpFlat) to ONE number and every ally is healed
 * at/below that exact HP, at every level - no percentage drift. The %
 * threshold is only a fallback when the floor is 0.
 *
 * Picking a floor for your game: enemies hit ~100-200 (200 on a crit),
 * and your HP pools are large (Elio 838-1204, Gale ~1492), so a floor
 * around 500-600 keeps everyone safe. ~550 is a good start.
 *
 * NOTE ON VARIATION: VK_AdaptiveAI tracks a same-skill streak PER actor.
 * On the very first auto turn nobody has a streak yet, so there is
 * nothing to vary away from - that is why variety appears from turn 2
 * onward. It is working as intended, not a delay/bug.
 *
 * BOSS TROOPS: put <No Battle Auto> in a Troop's note to disable smart
 * auto and defer to default BattleCore auto-battle.
 *
 * >>> LOAD ORDER: place BELOW VisuStella BattleCore and BELOW
 *     VK_AdaptiveAI.js in the Plugin Manager. <<<
 * ============================================================
 */

(() => {
    'use strict';

    const pluginName = "VK_SmartAutoBattle";
    const params = PluginManager.parameters(pluginName);
    const HEAL_THRESHOLD   = (parseInt(params['HealThreshold']) || 40) / 100;
    const HEAL_HP_FLAT     = parseInt(params['HealHpFlat']) || 0;
    const VARY             = params['VaryToAvoidCounter'] !== 'false';
    const PREFER_SKILLS    = params['PreferSkillsOverAttack'] !== 'false';
    const HEAL_PREF        = params['HealPreference'] || 'amount';
    const DEBUG            = params['DebugLog'] === 'true';

    function dbg() {
        if (!DEBUG) return;
        console.log.apply(console, ['[VK_SAB]'].concat([].slice.call(arguments)));
    }

    function adaptiveActive() { return !!(window.VK_AdaptiveAI); }
    function adaptiveThreshold() {
        if (window.VK_AdaptiveAI &&
            Number.isFinite(window.VK_AdaptiveAI.REPEAT_THRESHOLD)) {
            return window.VK_AdaptiveAI.REPEAT_THRESHOLD;
        }
        const p = PluginManager.parameters('VK_AdaptiveAI');
        const t = parseInt(p && p['RepeatThreshold']);
        return isNaN(t) ? 2 : t;
    }

    function smartAutoDisabled() {
        const troop = $gameTroop && $gameTroop.troop ? $gameTroop.troop() : null;
        if (troop && troop.name && /<No Battle Auto>/i.test(troop.name)) return true;
        if (troop && troop.id && $dataTroops[troop.id]) {
            const note = $dataTroops[troop.id].note || '';
            if (/<No Battle Auto>/i.test(note)) return true;
        }
        return false;
    }

    // --- "this turn" stamping so we never read stale last-turn actions ---
    function currentToken() { return $gameTroop ? $gameTroop.turnCount() : 0; }
    function freshActionsOf(member) {
        if (member._vkPlannedTurn !== currentToken()) return [];
        return member._actions || [];
    }

    function reservedCount(item) {
        let count = 0;
        for (const m of $gameParty.battleMembers()) {
            for (const a of freshActionsOf(m)) {
                if (a && a.isItem && a.isItem() && a.item() && a.item().id === item.id) {
                    count++;
                }
            }
        }
        return count;
    }
    function itemAvailable(item) {
        if (!item) return 0;
        return $gameParty.numItems(item) - reservedCount(item);
    }

    function recoverEffect(obj) {
        if (!obj) return null;
        return (obj.effects || []).find(e =>
            e.code === Game_Action.EFFECT_RECOVER_HP &&
            (e.value1 > 0 || e.value2 > 0)) || null;
    }

    // HP healing already queued on `member` by teammates who planned this turn.
    function incomingHeal(member) {
        let total = 0;
        for (const m of $gameParty.battleMembers()) {
            for (const a of freshActionsOf(m)) {
                if (!a || typeof a.item !== 'function') continue;
                const recover = recoverEffect(a.item());
                if (!recover) continue;
                let targets = [];
                try { targets = a.makeTargets() || []; } catch (e) { targets = []; }
                if (targets.indexOf(member) >= 0) {
                    total += (recover.value1 || 0) * member.mhp + (recover.value2 || 0);
                }
            }
        }
        return total;
    }
    function projectedHp(member) {
        return Math.min(member.mhp, member.hp + incomingHeal(member));
    }
    function needsHeal(member) {
        const hp = projectedHp(member);
        if (HEAL_HP_FLAT > 0) return hp <= HEAL_HP_FLAT;       // authoritative
        return hp / member.mhp < HEAL_THRESHOLD;              // fallback %
    }

    //=========================================================
    // OVERRIDES: cover BOTH auto-battle entry points.
    //  - makeAutoBattleActions: per-actor Auto Battle command + the base
    //    makeActions -> makeAutoBattleActions path.
    //  - makeActions: catches the case where BattleCore forces attack-only
    //    and never calls makeAutoBattleActions.
    // A per-turn stamp (_vkPlannedTurn) prevents double execution.
    //=========================================================
    const _Game_Actor_makeAutoBattleActions =
        Game_Actor.prototype.makeAutoBattleActions;
    Game_Actor.prototype.makeAutoBattleActions = function() {
        if (smartAutoDisabled()) {
            _Game_Actor_makeAutoBattleActions.call(this);
            return;
        }
        VK_SmartAutoBattle.applySmartActions(this);
    };

    const _Game_Actor_makeActions = Game_Actor.prototype.makeActions;
    Game_Actor.prototype.makeActions = function() {
        _Game_Actor_makeActions.call(this);
        if (smartAutoDisabled()) return;
        if (!this.isAutoBattle()) return;
        if (this.numActions() <= 0) return;
        if (this._vkPlannedTurn === currentToken()) return;  // already smart-planned
        VK_SmartAutoBattle.applySmartActions(this);
    };

    //=========================================================
    // DECISION CORE
    //=========================================================
    window.VK_SmartAutoBattle = {

        applySmartActions(actor) {
            const num = actor.numActions();
            if (num <= 0) return;
            actor.clearActions();
            actor._vkPlannedTurn = currentToken();   // mark fresh BEFORE building
            if (DEBUG) {
                dbg('--- ' + actor.name() + ' deciding (turn ' + currentToken() +
                    ', actions ' + num + ') HEAL_HP_FLAT=' + HEAL_HP_FLAT +
                    ' HEAL_%=' + HEAL_THRESHOLD);
                for (const m of $gameParty.aliveMembers()) {
                    dbg('   ' + m.name() + ' hp=' + m.hp + '/' + m.mhp +
                        ' projected=' + projectedHp(m) +
                        ' needsHeal=' + needsHeal(m));
                }
                const pots = $gameParty.items().filter(it => recoverEffect(it));
                dbg('   heal items in bag: ' +
                    (pots.length ? pots.map(it => it.name + ' x' +
                        $gameParty.numItems(it)).join(', ') : 'NONE'));
            }
            const plannedThisTurn = [];
            for (let i = 0; i < num; i++) {
                let action = this.decideAction(actor, plannedThisTurn);
                if (!action) {
                    action = new Game_Action(actor);
                    action.setAttack();
                    action.evaluate();
                }
                actor.setAction(i, action);
                plannedThisTurn.push(this.skillIdOf(action));
            }
            actor.setActionState('waiting');
        },

        skillIdOf(action) {
            if (!action) return 0;
            if (action.isItem()) return 0;
            if (action.isAttack()) return 1;
            return action.item() ? action.item().id : 0;
        },

        decideAction(actor, plannedThisTurn) {
            if (this.partyNeedsHealing()) {
                const heal = this.makeBestHeal(actor);
                if (heal) {
                    dbg('   -> HEAL ' + (heal.item() ? heal.item().name : '?'));
                    return heal;
                }
                dbg('   -> party needs healing but NO usable heal option found');
            } else {
                dbg('   -> nobody needs healing');
            }
            const off = this.makeBestOffensive(actor, plannedThisTurn);
            dbg('   -> ATTACK/SKILL ' +
                (off && off.item() ? off.item().name : 'Attack'));
            return off;
        },

        partyNeedsHealing() {
            return $gameParty.aliveMembers().some(m => needsHeal(m));
        },

        isFriendScoped(actor, obj, isItem) {
            const probe = new Game_Action(actor);
            if (isItem) probe.setItem(obj.id);
            else probe.setSkill(obj.id);
            return probe.isForFriend();
        },
        healAmount(obj, target) {
            const recover = (obj.effects || []).find(e =>
                e.code === Game_Action.EFFECT_RECOVER_HP);
            if (!recover) return 0;
            return (recover.value1 || 0) * target.mhp + (recover.value2 || 0);
        },

        makeBestHeal(actor) {
            const candidates = $gameParty.aliveMembers()
                .filter(m => m.hp < m.mhp && needsHeal(m))
                .sort((a, b) => {
                    const pa = projectedHp(a), pb = projectedHp(b);
                    if (pa !== pb) return pa - pb;
                    return a.hp - b.hp;
                });
            if (candidates.length === 0) { dbg('   makeBestHeal: no candidate allies'); return null; }
            const target = candidates[0];
            const members = $gameParty.battleMembers();
            const targetIndex = members.indexOf(target);
            if (targetIndex < 0) { dbg('   makeBestHeal: target not in battle members'); return null; }

            const options = [];
            for (const skill of actor.usableSkills()) {
                if (!recoverEffect(skill)) continue;
                if (!this.isFriendScoped(actor, skill, false)) continue;
                options.push({ type: 'skill', obj: skill,
                    amount: this.healAmount(skill, target) });
            }
            for (const item of $gameParty.items()) {
                if (!recoverEffect(item)) continue;
                if (!this.isFriendScoped(actor, item, true)) continue;
                if (!actor.canUse(item)) continue;
                if (itemAvailable(item) <= 0) continue;
                options.push({ type: 'item', obj: item,
                    amount: this.healAmount(item, target) });
            }
            if (options.length === 0) {
                dbg('   makeBestHeal: target ' + target.name() +
                    ' but 0 usable heal options (no heal skill / no usable potion)');
                return null;
            }

            options.sort((a, b) => {
                if (HEAL_PREF === 'item') {
                    if (a.type !== b.type) return a.type === 'item' ? -1 : 1;
                } else if (HEAL_PREF === 'skill') {
                    if (a.type !== b.type) return a.type === 'skill' ? -1 : 1;
                }
                return b.amount - a.amount;
            });

            const choice = options[0];
            const action = new Game_Action(actor);
            if (choice.type === 'item') action.setItem(choice.obj.id);
            else action.setSkill(choice.obj.id);
            action.setTarget(targetIndex);
            return action;
        },

        makeBestOffensive(actor, plannedThisTurn) {
            const candidates = [];
            const atk = new Game_Action(actor);
            atk.setAttack();
            candidates.push({ action: atk, value: atk.evaluate(), skillId: 1 });

            for (const skill of actor.usableSkills()) {
                const a = new Game_Action(actor);
                a.setSkill(skill.id);
                if (!a.isForOpponent()) continue;
                const value = a.evaluate();
                candidates.push({ action: a, value, skillId: skill.id });
            }

            let viable = candidates.filter(c => c.value > 0);
            if (viable.length === 0) {
                return candidates[0] ? candidates[0].action : null;
            }
            viable.sort((a, b) => {
                if (b.value !== a.value) return b.value - a.value;
                if (PREFER_SKILLS) {
                    const aIsSkill = a.skillId !== 1 ? 1 : 0;
                    const bIsSkill = b.skillId !== 1 ? 1 : 0;
                    return bIsSkill - aIsSkill;
                }
                return 0;
            });

            if (VARY && adaptiveActive()) {
                const safe = viable.find(c =>
                    !this.wouldTriggerCounter(actor, c.skillId, plannedThisTurn));
                if (safe) return safe.action;
            }
            return viable[0].action;
        },

        wouldTriggerCounter(actor, skillId, plannedThisTurn) {
            const threshold = adaptiveThreshold();
            const id = actor.actorId();
            const rec = ($gameTemp._vkStreak && $gameTemp._vkStreak[id]) || null;
            let lastSkill = rec ? rec.lastSkill : null;
            let streak = rec ? rec.streak : 0;
            for (const planned of plannedThisTurn) {
                if (planned === 0) continue;
                if (planned === lastSkill) streak += 1;
                else { lastSkill = planned; streak = 1; }
            }
            if (skillId === lastSkill) return streak + 1 >= threshold;
            return false;
        }
    };

})();