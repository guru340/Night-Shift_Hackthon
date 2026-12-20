import { test } from 'vitest';
import assert from 'node:assert/strict';
import { validatePatch } from '../../packages/integrations/tirion.ts';
import { redact } from '../../packages/persistence/store.ts';
const source = '@Test\nvoid testOrder() {\n  var job = CompletableFuture.runAsync(this::work);\n  Thread.sleep(80);\n  assertTrue(done);\n}';
test('only a single barrier replacement preserves the assertion and method', ()=>{
    assert.equal(validatePatch(source, {
        line: 4,
        replacement: 'job.join();'
    }), source.replace('Thread.sleep(80);', 'job.join();'));
    for (const replacement of [
        '@Disabled',
        'return;',
        'job.join(); return;',
        'Thread.sleep(900);',
        'bogus.get();',
        'assertTrue(true);',
        ''
    ]){
        assert.throws(()=>validatePatch(source, {
                line: 4,
                replacement
            }));
    }
    assert.throws(()=>validatePatch(source, {
            line: 5,
            replacement: 'job.get();'
        }));
    assert.throws(()=>validatePatch(source, {
            line: 4,
            replacement: 'job.join();',
            file: 'pom.xml'
        }));
});
test('redacts credentials before sending evidence', ()=>{
    assert.equal(redact('Bearer example123'), '[redacted]');
});
