import { cclegacy } from '../../cocos/core';
import {
    ClearFlagBit, ColorAttachment, DepthStencilAttachment, Format, Framebuffer, FramebufferInfo,
    LoadOp, Rect, RenderPass, RenderPassInfo, StoreOp, TextureInfo, TextureType, TextureUsageBit,
} from '../../cocos/gfx';
import type { RenderWindow } from '../../cocos/render-scene/core/render-window';
import { ForwardPipeline } from '../../cocos/rendering/forward/forward-pipeline';
import { Executor } from '../../cocos/rendering/custom/executor';
import {
    DescriptorSetData, LayoutGraphData, LayoutGraphDataValue, PipelineLayoutData, RenderPhaseData, RenderStageData,
} from '../../cocos/rendering/custom/layout-graph';
import { QueueHint, UpdateFrequency } from '../../cocos/rendering/custom/types';
import { WebPipeline } from '../../cocos/rendering/custom/web-pipeline';

const SIZE = 64;

function makeFramebuffer (format: Format): Framebuffer {
    const device = cclegacy.director.root.device;
    const color = device.createTexture(new TextureInfo(
        TextureType.TEX2D, TextureUsageBit.COLOR_ATTACHMENT, Format.RGBA8, SIZE, SIZE,
    ));
    const depth = format === Format.UNKNOWN ? null : device.createTexture(new TextureInfo(
        TextureType.TEX2D, TextureUsageBit.DEPTH_STENCIL_ATTACHMENT, format, SIZE, SIZE,
    ));
    const pass = device.createRenderPass(new RenderPassInfo(
        [new ColorAttachment(Format.RGBA8)], new DepthStencilAttachment(format),
    ));
    return device.createFramebuffer(new FramebufferInfo(pass, [color], depth));
}

describe('Camera pass depth attachments', () => {
    test('forward accepts a color-only target and caches each attachment format separately', () => {
        const pipeline = new ForwardPipeline();
        Object.assign(pipeline, { _device: cclegacy.director.root.device });
        const passes = [Format.UNKNOWN, Format.DEPTH, Format.DEPTH_STENCIL].map((format) => {
            const fb = makeFramebuffer(format);
            const pass = pipeline.getRenderPass(ClearFlagBit.ALL, fb);
            expect(pass.depthStencilAttachment?.format).toBe(format);
            expect(pipeline.getRenderPass(ClearFlagBit.ALL, fb)).toBe(pass);
            return pass;
        });
        expect(new Set(passes).size).toBe(3);
    });

    test('custom tracks external framebuffer changes even when the graph requests stencil', () => {
        const graph = new LayoutGraphData();
        ['cc_time', 'cc_screenSize', 'cc_nativeSize', 'cc_debug_view_mode'].forEach((name, i) => {
            graph.constantIndex.set(name, i);
        });
        const layout = new PipelineLayoutData();
        layout.getSets().set(UpdateFrequency.PER_PASS, new DescriptorSetData());
        const stage = graph.addVertex<LayoutGraphDataValue.RenderStage>(
            LayoutGraphDataValue.RenderStage, new RenderStageData(), 'default',
            UpdateFrequency.PER_PASS, layout,
        );
        const phase = graph.addVertex<LayoutGraphDataValue.RenderPhase>(
            LayoutGraphDataValue.RenderPhase, new RenderPhaseData(), 'default',
            UpdateFrequency.PER_PHASE, new PipelineLayoutData(), stage,
        );
        const pipeline = new WebPipeline(graph);
        const root = cclegacy.director.root;
        const previous = root.pipeline;
        const rendering = cclegacy.rendering;
        const compile = jest.spyOn(pipeline as any, '_compileMaterial').mockImplementation(() => {});
        pipeline.activate(null!);
        let executor: Executor | undefined;
        const begin = jest.spyOn(pipeline.device.commandBuffer, 'beginRenderPass');
        const render = (format: Format): RenderPass => {
            const framebuffer = makeFramebuffer(format);
            const window = { framebuffer, width: SIZE, height: SIZE } as RenderWindow;
            pipeline.addRenderWindow('color', Format.RGBA8, SIZE, SIZE, window, 'depth');
            pipeline.beginSetup();
            const pass = pipeline.addRenderPass(SIZE, SIZE, 'default');
            pass.addRenderTarget('color');
            pass.addDepthStencil('depth', LoadOp.LOAD, StoreOp.DISCARD);
            pass.addQueue(QueueHint.NONE).addDraw3D({ viewport: new Rect(0, 0, 1, 1) } as any, []);
            pipeline.endSetup();
            pipeline.compile();
            begin.mockClear();
            executor!.execute(pipeline.renderGraph!);
            pipeline.endFrame();
            expect(begin).toHaveBeenCalledTimes(1);
            const [actual, target] = begin.mock.calls[0];
            expect(target).toBe(framebuffer);
            expect(actual.depthStencilAttachment).toMatchObject({
                format,
                depthLoadOp: LoadOp.LOAD,
                stencilStoreOp: StoreOp.DISCARD,
            });
            return actual;
        };
        try {
            root._pipeline = pipeline;
            cclegacy.rendering = { getPassID: () => stage, getPhaseID: () => phase };
            executor = new Executor(pipeline, pipeline.device, pipeline.resourceGraph, graph, SIZE, SIZE);
            const depth = render(Format.DEPTH);
            expect(render(Format.DEPTH)).toBe(depth);
            const stencil = render(Format.DEPTH_STENCIL);
            expect(stencil).not.toBe(depth);
            render(Format.UNKNOWN);
            render(Format.DEPTH);
        } finally {
            begin.mockRestore();
            compile.mockRestore();
            executor?.release();
            pipeline.destroy();
            root._pipeline = previous;
            cclegacy.rendering = rendering;
        }
    });
});
